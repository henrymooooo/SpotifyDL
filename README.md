# SpotifyDL

A Windows desktop app that downloads tracks, albums and playlists from your Spotify Premium account. Paste a Spotify link and it queues the songs, shows overall progress with a time estimate, and lets you pause and resume. Closing the window sends it to the system tray, where downloads keep going. If you quit from the tray, unfinished downloads come back paused the next time you open it. When Spotify starts refusing downloads, SpotifyDL pauses and tries again on its own.

## Run it on Windows

Install [uv](https://docs.astral.sh/uv/), [Node.js 22](https://nodejs.org/), the [.NET 10 SDK](https://dotnet.microsoft.com/download) and [FFmpeg](https://ffmpeg.org/) (on your `PATH`). The window uses the WebView2 runtime, which Windows 11 already has.

Then double-click `start-SpotifyDL.bat`. The first run installs dependencies and builds the app, so it takes a few minutes. Later runs open straight away.

## Set up Spotify

1. Go to **Accounts → Add account → Spotify** and choose **Sign in with Spotify**. Open https://spotify.com/pair on any device, enter the code and approve. The account needs Premium.
2. Create an app in the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) and copy its Client ID and Client Secret into **Settings → API config**. SpotifyDL uses them to look up track and album details.
3. Paste a Spotify link into the search page and click **Download**.

Liked Songs and local files in playlists can't be downloaded.

Settings and account sessions are stored in `%APPDATA%\onthespot`.

## Run it with Docker

Docker runs the web version at `http://127.0.0.1:6767`, without the desktop window:

```bash
docker compose up -d --build
```

Downloads and settings go in `./otsdata`. To change the port or folders, copy `.env.example` to `.env` and edit it.

## Use at your own risk

Downloading from Spotify is against its terms of service, and Spotify can lock accounts that do it. Read the [disclaimer](DISCLAIMER.md).

## License

GPL-2.0, see [LICENSE](LICENSE). SpotifyDL is a modified version of [OnTheSpot](https://github.com/justin025/onthespot).
