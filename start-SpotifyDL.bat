@echo off
cd /d "%~dp0"
if not exist "api\.venv\Scripts\python.exe" (
    uv sync --project api --python 3.12 || exit /b 1
)
if not exist "ui\dist\index.html" (
    call npm --prefix ui ci || exit /b 1
    call npm --prefix ui run build || exit /b 1
)
if not exist SpotifyDL.exe (
    dotnet publish desktop\SpotifyDL.csproj -c Release || exit /b 1
    copy /y desktop\bin\Release\net10.0-windows\win-x64\publish\SpotifyDL.exe . || exit /b 1
)
start "" "%~dp0SpotifyDL.exe"
