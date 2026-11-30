"""Drive access for the owner content flow, confined to the "YouTubeAutomation Studio" folder tree.

Every file touched is checked to live under the configured root folder (walking its parents), so the
rest of the owner's Drive is never read or written. Folder layout:
  videos/  feedback/  resource/<date>/  requests/  thumbnails/  archive/
  settings.json  queue.json  learnings.json  notifications.json  styles.json
"""
from __future__ import annotations

import io
import json
from pathlib import Path

import yaml

from studio.core.config import ROOT

FOLDER_MIME = "application/vnd.google-apps.folder"
FIELDS = "id,name,mimeType,size,parents,createdTime,modifiedTime,trashed"


def load_config() -> dict:
    return yaml.safe_load((ROOT / "config" / "content.yaml").read_text(encoding="utf-8"))


class OutsideStudio(PermissionError):
    pass


class StudioDrive:
    def __init__(self, service, root_id: str):
        self.svc = service
        self.root = root_id
        self._inside: dict[str, bool] = {root_id: True}

    # ---- guard
    def check_inside(self, file_id: str) -> None:
        if not self._is_inside(file_id, depth=0):
            raise OutsideStudio(f"{file_id} is not inside the Studio folder")

    def _is_inside(self, file_id: str, depth: int) -> bool:
        if file_id in self._inside:
            return self._inside[file_id]
        if depth > 6:
            return False
        meta = self.svc.files().get(fileId=file_id, fields="id,parents,trashed").execute()
        ok = not meta.get("trashed") and any(self._is_inside(p, depth + 1) for p in meta.get("parents", []))
        self._inside[file_id] = ok
        return ok

    # ---- folders
    def folder(self, name: str, parent: str | None = None, create: bool = True) -> str | None:
        parent = parent or self.root
        self.check_inside(parent)
        q = (f"name = '{_q(name)}' and '{parent}' in parents and mimeType = '{FOLDER_MIME}' "
             "and trashed = false")
        hits = self.svc.files().list(q=q, fields="files(id)").execute().get("files", [])
        if hits:
            self._inside[hits[0]["id"]] = True
            return hits[0]["id"]
        if not create:
            return None
        fid = self.svc.files().create(body={"name": name, "mimeType": FOLDER_MIME, "parents": [parent]},
                                      fields="id").execute()["id"]
        self._inside[fid] = True
        return fid

    def list_files(self, folder_id: str, mime_contains: str | None = None, name_prefix: str | None = None) -> list[dict]:
        self.check_inside(folder_id)
        q = f"'{folder_id}' in parents and trashed = false and mimeType != '{FOLDER_MIME}'"
        if mime_contains:
            q += f" and mimeType contains '{_q(mime_contains)}'"
        if name_prefix:
            q += f" and name contains '{_q(name_prefix)}'"
        res = self.svc.files().list(q=q, fields=f"files({FIELDS})", orderBy="name", pageSize=200).execute()
        files = res.get("files", [])
        for f in files:
            self._inside[f["id"]] = True
        return files

    def find(self, name: str, folder_id: str | None = None) -> dict | None:
        folder_id = folder_id or self.root
        self.check_inside(folder_id)
        q = f"name = '{_q(name)}' and '{folder_id}' in parents and trashed = false"
        hits = self.svc.files().list(q=q, fields=f"files({FIELDS})").execute().get("files", [])
        if hits:
            self._inside[hits[0]["id"]] = True
        return hits[0] if hits else None

    # ---- content
    def download(self, file_id: str, dest: Path) -> Path:
        from googleapiclient.http import MediaIoBaseDownload
        self.check_inside(file_id)
        dest.parent.mkdir(parents=True, exist_ok=True)
        req = self.svc.files().get_media(fileId=file_id)
        with open(dest, "wb") as fh:
            dl = MediaIoBaseDownload(fh, req, chunksize=8 * 1024 * 1024)
            done = False
            while not done:
                _, done = dl.next_chunk(num_retries=3)
        return dest

    def upload(self, path: Path, folder_id: str, mime: str, name: str | None = None) -> dict:
        from googleapiclient.http import MediaFileUpload
        self.check_inside(folder_id)
        media = MediaFileUpload(str(path), mimetype=mime, resumable=True, chunksize=8 * 1024 * 1024)
        f = self.svc.files().create(body={"name": name or path.name, "parents": [folder_id]},
                                    media_body=media, fields=FIELDS).execute()
        self._inside[f["id"]] = True
        return f

    def read_json(self, name: str, default, folder_id: str | None = None):
        f = self.find(name, folder_id)
        if not f:
            return default
        data = self.svc.files().get_media(fileId=f["id"]).execute()
        try:
            return json.loads(data.decode("utf-8") if isinstance(data, bytes) else data)
        except ValueError:
            return default

    def read_json_id(self, file_id: str, default):
        self.check_inside(file_id)
        data = self.svc.files().get_media(fileId=file_id).execute()
        try:
            return json.loads(data.decode("utf-8") if isinstance(data, bytes) else data)
        except ValueError:
            return default

    def write_json(self, name: str, obj, folder_id: str | None = None) -> dict:
        from googleapiclient.http import MediaIoBaseUpload
        folder_id = folder_id or self.root
        self.check_inside(folder_id)
        body = io.BytesIO(json.dumps(obj, indent=2, ensure_ascii=False).encode("utf-8"))
        media = MediaIoBaseUpload(body, mimetype="application/json")
        existing = self.find(name, folder_id)
        if existing:
            return self.svc.files().update(fileId=existing["id"], media_body=media, fields=FIELDS).execute()
        f = self.svc.files().create(body={"name": name, "parents": [folder_id]}, media_body=media,
                                    fields=FIELDS).execute()
        self._inside[f["id"]] = True
        return f


def _q(s: str) -> str:
    return s.replace("\\", "\\\\").replace("'", "\\'")
