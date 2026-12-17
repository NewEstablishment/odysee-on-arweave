export const HYPERBEAM_MODE_STORAGE_KEY = 'odysee-hyperbeam-mode';

export const HYPERBEAM_MODES = {
  original: 'original',
  hyperbeam: 'hyperbeam',
} as const;

export type HyperbeamMode = (typeof HYPERBEAM_MODES)[keyof typeof HYPERBEAM_MODES];

export function getHyperbeamMode(): HyperbeamMode {
  if (typeof window === 'undefined') return HYPERBEAM_MODES.hyperbeam;

  const value = window.localStorage.getItem(HYPERBEAM_MODE_STORAGE_KEY);
  if (value === 'hybrid') return HYPERBEAM_MODES.hyperbeam;
  if (value === HYPERBEAM_MODES.original || value === HYPERBEAM_MODES.hyperbeam) {
    return value;
  }

  return HYPERBEAM_MODES.hyperbeam;
}

export function setHyperbeamMode(mode: HyperbeamMode) {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(HYPERBEAM_MODE_STORAGE_KEY, mode);
  window.dispatchEvent(new CustomEvent('odysee-hyperbeam-mode-change', { detail: mode }));
}

export function isHyperbeamEnabled() {
  return getHyperbeamMode() !== HYPERBEAM_MODES.original;
}

export function isHyperbeamFullMode() {
  return getHyperbeamMode() === HYPERBEAM_MODES.hyperbeam;
}

export function shouldSendHyperbeamAuthHeaders() {
  return false;
}

export function shouldAllowOriginalNetworkFallback() {
  return !isHyperbeamEnabled();
}
