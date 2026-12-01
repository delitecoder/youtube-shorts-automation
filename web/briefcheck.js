/* Brief quality gates for the browser. Mirrors check_v3 / finalize in src/studio/content/creative.py exactly
 * (tests/test_brief_parity.py runs both on the same briefs and requires the same problems). Used to check Gemini's
 * draft before it is saved; Claude's briefs are checked by the Python side. */
(function (root) {
  "use strict";
  const MOTIONS = ["zoom_in", "zoom_out", "pan_left", "pan_right"];
  const PHOTO = new Set(["realistic_photo", "original_footage", "3d_render", "film_grain_documentary"]);
  const AI_LOOK = ["hyper-realistic", "hyperrealistic", "photorealistic", "photo-realistic", "8k", "4k", "ultra detailed", "ultra-detailed", "highly detailed",
    "intricate", "masterpiece", "trending on artstation", "artstation", "octane render", "unreal engine", "cinematic lighting", "dramatic lighting", "volumetric",
    "bokeh", "lens flare", "glowing", "neon", "epic", "stunning", "fingers", "realistic human", "close-up of a face", "skin texture"];
  const SIZES = { short: { image: [1080, 1920], thumbnail: [1080, 1920] }, long: { image: [1920, 1080], thumbnail: [1280, 720] } };
  const QUOTED = /["“][^"”]{1,60}["”]/;
  const HEX = /^#[0-9a-fA-F]{6}$/;
  const SIZE_MARK = /\b(9:16|16:9)\b/;
  const words = (t) => String(t == null ? "" : t).split(/\s+/).filter(Boolean).length;
  const str = (v) => (v == null ? "" : String(v));
  function sizePhrase(fmt, kind) { const [w, h] = (SIZES[fmt] || SIZES.short)[kind || "image"]; return `${h > w ? "Vertical 9:16" : "Widescreen 16:9"}, ${w} by ${h} pixels.`; }
  function aiLook(prompt) {
    const low = String(prompt).toLowerCase(), out = [];
    for (const t of AI_LOOK) if (new RegExp("(?<![a-z0-9])" + t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?![a-z0-9])").test(low)) out.push(t);
    return out;
  }
  const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

  function check(brief, style) {
    const p = [], vp = brief.visual_plan;
    if (!isObj(vp)) return ["visual_plan is missing: plan the whole video's look before writing scene prompts"];
    for (const k of ["concept", "composition"]) if (!str(vp[k]).trim()) p.push(`visual_plan.${k} is empty`);
    if (!Array.isArray(vp.arc) || !vp.arc.length) p.push("visual_plan.arc must list the mood of each scene");
    const pal = vp.palette;
    if (!Array.isArray(pal) || pal.length < 3 || !pal.every((c) => isObj(c) && HEX.test(str(c.hex)) && str(c.name).trim())) p.push("visual_plan.palette needs at least 3 named colours with #RRGGBB values");
    const anchor = str(vp.style_anchor).trim();
    if (anchor.length < 20) p.push("visual_plan.style_anchor must be a sentence of at least 20 characters");
    const recurring = {};
    for (const r of Array.isArray(vp.recurring) ? vp.recurring : []) if (isObj(r)) recurring[str(r.name).trim()] = str(r.description).trim();
    const scenes = brief.scenes;
    if (!Array.isArray(scenes) || !scenes.length) return p.concat(["scenes must list one card per scene"]);
    const board = brief.storyboard;
    if (Array.isArray(board) && board.length && board.length !== scenes.length) p.push(`${scenes.length} scene cards but ${board.length} storyboard scenes: they must match`);
    if (Array.isArray(vp.arc) && vp.arc.length && vp.arc.length !== scenes.length) p.push(`visual_plan.arc has ${vp.arc.length} moods for ${scenes.length} scenes`);
    const want = new Set((Array.isArray(pal) ? pal : []).filter(isObj).map((c) => str(c.hex).toLowerCase()));
    scenes.forEach((sc, idx) => {
      const i = idx + 1;
      if (!isObj(sc)) { p.push(`scene ${i}: must be an object`); return; }
      const prompt = str(sc.prompt), w = words(prompt);
      if (w < 60 || w > 300) p.push(`scene ${i}: prompt is ${w} words; write 60 to 300 with subject, composition, background, lighting and colours`);
      if (anchor && !prompt.toLowerCase().includes(anchor.toLowerCase())) p.push(`scene ${i}: prompt must contain the style_anchor sentence word for word`);
      if (QUOTED.test(prompt)) p.push(`scene ${i}: no quoted text in a scene image prompt (scene images carry no words)`);
      const hexes = new Set((prompt.match(/#[0-9a-fA-F]{6}/g) || []).map((h) => h.toLowerCase()));
      let shared = 0; hexes.forEach((h) => { if (want.has(h)) shared++; });
      if (shared < Math.min(2, want.size)) p.push(`scene ${i}: name at least 2 colours from the palette with their #RRGGBB values so every scene matches`);
      if (!PHOTO.has(style)) { const tells = aiLook(prompt); if (tells.length) p.push(`scene ${i}: remove words that make images look machine-made: ${tells.join(", ")}`); }
      if (!MOTIONS.includes(sc.motion)) p.push(`scene ${i}: motion must be one of ${MOTIONS.join(", ")}`);
      for (const f of ["narration", "shot", "avoid"]) if (!str(sc[f]).trim()) p.push(`scene ${i}: ${f} is empty`);
      for (const name of Array.isArray(sc.continuity) ? sc.continuity : []) {
        const desc = recurring[str(name)];
        if (desc === undefined) p.push(`scene ${i}: continuity names '${name}' which is not in visual_plan.recurring`);
        else if (!prompt.toLowerCase().includes(desc.toLowerCase())) p.push(`scene ${i}: prompt must repeat the description of '${name}' word for word`);
      }
    });
    const th = brief.thumbnail;
    if (!isObj(th)) p.push("thumbnail must be one object with prompt and title_words");
    else {
      const tw = words(th.prompt);
      if (tw < 60 || tw > 300) p.push(`thumbnail prompt is ${tw} words; write 60 to 300`);
      if (QUOTED.test(str(th.prompt))) p.push("thumbnail prompt must be a picture only; the app adds the title words");
      if (!PHOTO.has(style) && aiLook(str(th.prompt)).length) p.push("thumbnail prompt: remove words that make images look machine-made: " + aiLook(str(th.prompt)).join(", "));
      const tws = words(th.title_words);
      if (tws < 1 || tws > 3) p.push("thumbnail.title_words must be 1 to 3 words");
    }
    if (Array.isArray(brief.thumbnail_prompts) && brief.thumbnail_prompts.length > 1) p.push("one thumbnail only: remove the extra thumbnail prompts");
    return p;
  }

  function finalize(brief) {
    const out = JSON.parse(JSON.stringify(brief)), fmt = out.format || "short";
    if (Array.isArray(out.scenes) && out.scenes.length) {
      out.scenes = out.scenes.map((sc) => (typeof sc.prompt === "string" && !SIZE_MARK.test(sc.prompt) ? Object.assign({}, sc, { prompt: `${sc.prompt.replace(/[.\s]+$/, "")}. ${sizePhrase(fmt, "image")}` }) : sc));
      out.image_prompts = out.scenes.map((sc) => sc.prompt || "");
    }
    if (isObj(out.thumbnail)) {
      if (typeof out.thumbnail.prompt === "string" && !SIZE_MARK.test(out.thumbnail.prompt)) out.thumbnail.prompt = `${out.thumbnail.prompt.replace(/[.\s]+$/, "")}. ${sizePhrase(fmt, "thumbnail")}`;
      out.thumbnail_prompts = [out.thumbnail.prompt || ""]; out.background_prompts = [];
    }
    return out;
  }

  const api = { check, finalize, aiLook, sizePhrase, SIZES, MOTIONS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.StudioBrief = api;
})(typeof window !== "undefined" ? window : globalThis);
