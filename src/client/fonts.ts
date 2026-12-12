// Bundled so the dashboard looks the same everywhere: Raspberry Pi OS ships neither font,
// and falls back to its own sans font and a patchy emoji set. Each font is split by unicode
// range, so the browser only downloads the parts a page actually uses.
import '@fontsource-variable/noto-sans';
import '@fontsource/noto-color-emoji';
