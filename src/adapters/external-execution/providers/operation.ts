import { ExternalOperation } from '../contracts';

/** Declares one allowed operation. `access` is chosen by hand: it does not follow from the HTTP method. */
export const op = (name: string, method: ExternalOperation['method'], template: string, access: ExternalOperation['access'], scopes: string[], query: string[] = []): ExternalOperation => ({ name, method, template, access, scopes, query });
