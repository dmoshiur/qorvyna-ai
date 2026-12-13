# Local music generation

QORVYNA can create a short song with ACE-Step 1.5 on the same Windows PC. On a Ryzen 5 5600G with Radeon Vega 7 integrated graphics, the supported path is CPU inference; generation can take several minutes. The starter configuration uses the Turbo model, a single 30-second MP3, and disables the optional language model to keep memory use lower.

## One-time setup

Run in PowerShell from the repository root:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/setup-local-music.ps1
```

This installs Python 3.11 and ACE-Step's CPU-compatible dependencies into the ignored `.local` folder. The first start downloads about 6.5 GB of Turbo, text-encoder, and VAE weights. The optional 1.7B language model is skipped to save bandwidth and RAM; ACE-Step runs in DiT-only mode.

## Start the local service

```powershell
powershell -ExecutionPolicy Bypass -File scripts/start-local-music.ps1
```

The API binds only to `127.0.0.1:8001`, requires a random key stored in the ignored `.env.local`, and is not exposed through Cloudflare. `scripts/start-qorvyna.ps1` also starts it hidden when QORVYNA launches at Windows sign-in.

In chat, open **+ → Create music locally**, describe the song, then send. QORVYNA stores the resulting MP3 in the configured THM Cloud media storage and shows a private player/download control in that conversation.

## Local storage and privacy

- ACE-Step model files are stored under `%LOCALAPPDATA%\Qorvyna\acestep-models`.
- Generated audio is saved through the configured THM Cloud storage gateway.
- The ACE-Step API key remains local in `.env.local`; it is not sent to the browser or committed to Git.
- No external music API is used.
