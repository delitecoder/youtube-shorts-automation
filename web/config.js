// Public configuration only. No secrets here: OAuth client IDs are public by design.
// Fill these in after creating the Drive folder, the Content sheet and the OAuth "Web" client
// (Google Cloud → Credentials → OAuth client ID → Web application, origin = your Vercel URL).
window.STUDIO_CONFIG = {
  CLIENT_ID: "294446816705-2dvcnk6rpvehsju90tb4ft763vnjl7p5.apps.googleusercontent.com",
  ROOT_FOLDER_ID: "1DrkaYk2eLFrR87ERSIWMVzlVlwct-m2V",     // YouTubeAutomation/ folder
  CONTENT_SHEET_ID: "1hLOmbC7kJy_KcoETe2CfHtkhDQ36t_hZVIiUpel2usQ",        // Google Sheet, tab "Content"
  SCOPES: [
    "https://www.googleapis.com/auth/drive",
    "https://www.googleapis.com/auth/spreadsheets",
    "https://www.googleapis.com/auth/youtube.readonly",
    "https://www.googleapis.com/auth/yt-analytics.readonly",
    "https://www.googleapis.com/auth/youtube.upload",
    "https://www.googleapis.com/auth/youtube.force-ssl",
  ].join(" "),
};
