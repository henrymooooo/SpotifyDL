class TrackUnavailableError(Exception):
    """Raised when a track has no playable version (not a connection issue)."""


class DownloadCancelled(Exception):
    """Raised when user cancels the download"""

class SpotifyPlaylistUnavailableError(Exception):
    """Raised when a Spotify playlist cannot be loaded."""

class SpotifyStreamStalled(TimeoutError):
    """No audio chunk arrived before the download deadline."""


class SpotifyAudioKeyRefused(RuntimeError):
    message = "Spotify refused the audio key. Manual retry required."


class SpotifyNetworkError(ConnectionError):
    """A temporary connection failure during a Spotify metadata request."""


class SpotifyRateLimited(Exception):
    """Retry the current download's metadata after this host's cooldown."""


class SpotifyAPIUnavailableError(Exception):
    """Raised when Spotify API is unavailable (connection issue)."""


class UnsupportedItemError(Exception):
    """Raised when a recognised URL points to something SpotifyDL cannot download."""
