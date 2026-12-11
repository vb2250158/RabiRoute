# Video production workspace (local only)

This directory is the local working area for RabiRoute promotional video
production. It is ignored by Git on purpose.

## Why it is ignored

Production assets carry material that must not be published with the source code:

- raw screen captures with account names, local paths, private chats and logs;
- narration audio, TTS caches and intermediate render frames;
- concept drafts, copy variants and publish data;
- generated stills and clips whose licensing or provenance is per-project.

Only this README is tracked, so the convention stays visible to the next person
without shipping the assets.

## Layout

```
video-production/
  package.json            local render tooling (puppeteer-core), never published
  <project>/
    script/               creative brief, narration script, segment data
    audio/                narration takes and TTS output
    subtitles/            generated SRT/ASS aligned to the real audio track
    assets/               sourced stills, captures and licensed media
      gen/                generated stills (record prompt + model in the manifest)
      shots/              real WebGUI captures used in the film
    edit/                 timeline, HTML/CSS render scenes and build scripts
    exports/              finished renders
    manifest.json         asset provenance, versions and review status
```

## Rules

- One project directory per film, named `<topic>-<yyyymmdd>`.
- Real captures are preferred over mockups for product claims; anything generated
  is marked as generated in `manifest.json`.
- Do not copy private captures into tracked documentation, issues or skill assets.
- Delete intermediate frame sequences once a render is finalised.
