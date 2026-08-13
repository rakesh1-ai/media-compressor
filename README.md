# CompressPro AI

Compress video, audio and image files with a Node.js + Express backend.

## Local development

1. Install Node.js 18+.
2. Open CMD/PowerShell in this folder.
3. Run `npm install`.
4. Run `npm start`.
5. Open `http://localhost:3000`.

Local uploads can be up to 1 GB.

## Vercel deployment

This project includes a Vercel-compatible Express entry point:

- `api/index.js` — Vercel function entry.
- `app.js` — shared Express application.
- `server.js` — local Node server.
- `vercel.json` — Vercel routing and function configuration.

### Important Vercel upload limitation

Vercel Functions currently limit request payloads to 4.5 MB. This project therefore limits direct Vercel uploads to 4 MB so the API can return a normal error instead of crashing on large requests.

For a production compressor that accepts large videos/audio files, use direct-to-storage uploads (for example Vercel Blob or another object-storage service) and process the stored file asynchronously. Do not send 100 MB–1 GB media through a Vercel Function request.

### Filesystem

Vercel's deployed filesystem is read-only except for `/tmp`. The application now uses `/tmp/compresspro-ai` when deployed on Vercel, while local development continues using the project's `uploads/` and `outputs/` folders.

Because `/tmp` is temporary, Vercel history/output files are not permanent storage. For permanent history and downloads, connect a database/object-storage service.

## Supported media

- Video: MP4, WebM, MOV, AVI, MKV and other FFmpeg-readable containers.
- Audio: MP3, WAV, M4A/AAC, OGG/WebM and other FFmpeg-readable audio.
- Images: JPEG, PNG, WebP, GIF, TIFF, AVIF. Images are output as WebP.

FFmpeg is provided by `ffmpeg-static`; Sharp handles image compression.


## Security

This build uses Multer 2.2.x and configures strict multipart limits, including `fieldNestingDepth`, to address current Multer upload denial-of-service advisories.
