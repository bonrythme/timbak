export function apiOrigin(apiUrl: string): string;
export function cspFor(apiUrl: string): string;
export function devCspFor(apiUrl: string): string;
export function buildConfig(apiUrl: string, version?: string): { version?: string; app: { security: { csp: string; devCsp: string } } };
