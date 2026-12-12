// Bundled so text looks the same everywhere (Raspberry Pi OS doesn't ship Noto Sans). It's split by
// unicode range, so the browser only downloads the parts a page uses. Emoji come from the system's
// Noto Color Emoji instead: the web font version renders blank in GPU-accelerated Chromium.
import '@fontsource-variable/noto-sans';
