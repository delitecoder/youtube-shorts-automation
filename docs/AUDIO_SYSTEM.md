# Audio system

Config: `config/audio.yaml`, `config/pronunciation.yaml` (+ Pronunciation tab).

1. **Voice** (owner 2026-11-29): ElevenLabs (`ELEVENLABS_VOICE_ID`, default "Vikram", Indian English; key is a
   network secret for api.elevenlabs.io) → Google Chirp 3 HD en-IN (free-tier caps) → Edge en-IN-PrabhatNeural →
   Kokoro. Credit/quota errors move the WHOLE video to the next provider; one voice per video; clips cached by
   exact text. Tamil: Google ta-IN Chirp 3 HD → WaveNet. The pronunciation dictionary and acronym rule change only the spoken text, never captions.
2. **Cue sheet** (`audio/cues.py`): every SFX/music cue has a reason tied to the picture; no whoosh on plain fades.
   Every scene carries 2–6 `audio_events` (default −9 dB). Earshot SFX: `scripts/import_sfx_pack.py` maps the
   pack to the library categories (whoosh, pop, tick, chime, impact, notify, money, typing, fail, success).
3. **Mix** (`audio/stems.py`): dialogue-anchored gains — dialogue −20 LUFS, music −14 dB and ambience −24 dB
   relative; HPF, de-esser, compressor, a music speech-band dip and sidechain ducking (threshold 0.03, ratio 4).
   Four stereo 48 kHz stems are exported: dialogue, music, sfx, ambience.
4. **Master** (`audio/mastering.py`): −14 LUFS integrated, −1 dBTP.
5. **QC** (`audio/qc.py`, blocks submit): clipping, true peak, LUFS, LRA, silence, speech-over-music ratio,
   empty or corrupt audio, and ASR word error rate (`audio/speech.py`, faster-whisper base.en on CPU) with
   number/unit/acronym normalisation. Tamil ASR is reported as unknown, never as passed.
