export interface PublicAuthConfig {
  turnstileEnabled: boolean;
  turnstileSiteKey: string | null;
  socialProviders: {
    google: boolean;
    facebook: boolean;
    github: boolean;
  };
}

let cachedAuthConfigPromise: Promise<PublicAuthConfig> | null = null;

const EMPTY_CONFIG: PublicAuthConfig = {
  turnstileEnabled: false,
  turnstileSiteKey: null,
  socialProviders: {
    google: false,
    facebook: false,
    github: false
  }
};

export function fetchPublicAuthConfig(): Promise<PublicAuthConfig> {
  if (!cachedAuthConfigPromise) {
    cachedAuthConfigPromise = fetch('/api/v2/auth/config', { credentials: 'same-origin' })
      .then(async (res) => {
        if (!res.ok) return EMPTY_CONFIG;
        const json = (await res.json()) as Partial<PublicAuthConfig>;
        return {
          turnstileEnabled: Boolean(json.turnstileEnabled),
          turnstileSiteKey:
            json.turnstileEnabled && typeof json.turnstileSiteKey === 'string' && json.turnstileSiteKey.trim()
              ? json.turnstileSiteKey.trim()
              : null,
          socialProviders: {
            google: Boolean(json.socialProviders?.google),
            facebook: Boolean(json.socialProviders?.facebook),
            github: Boolean(json.socialProviders?.github)
          }
        };
      })
      .catch(() => EMPTY_CONFIG);
  }
  return cachedAuthConfigPromise;
}
