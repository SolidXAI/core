import { externalFormInput, externalUiReturnUrl } from './external-connection-form-input';

describe('External connection native form compatibility', () => {
    it('coerces only known multipart form fields', () => {
        expect(externalFormInput({ name: 'Google', description: '', isActive: 'true', clientSecret: 'opaque' }, 'provider', false))
            .toEqual({ name: 'Google', description: null, isActive: true, clientSecret: 'opaque' });
        expect(externalFormInput({ name: 'Google', description: '', isActive: '', code: 'changed', clientSecret: 'do-not-save' }, 'provider', true))
            .toEqual({ name: 'Google', description: null, isActive: false });
        expect(externalFormInput({ name: 'Connection', providerId: '4', ownershipType: 'shared', status: 'connected' }, 'connection', true))
            .toEqual({ name: 'Connection' });
        expect(externalFormInput({ name: 'GitHub', authenticationTypes: '["api_key"]' }, 'provider', false)).toEqual({ name: 'GitHub', authenticationTypes: ['api_key'] });
        expect(externalFormInput({ name: 'GitHub', authenticationTypes: '["api_key"]' }, 'provider', true)).toEqual({ name: 'GitHub' });
        expect(externalFormInput({ name: 'GitHub', authenticationType: 'api_key' }, 'connection', true)).toEqual({ name: 'GitHub' });
        expect(() => externalFormInput({ authenticationTypes: 'api_key' }, 'provider', false)).toThrow();
        expect(() => externalFormInput({ secret: 'x' }, 'connection', false)).toThrow();
        expect(() => externalFormInput({ accessToken: 'x' }, 'connection', false)).toThrow();
        expect(() => externalFormInput({ isActive: 'invalid' }, 'provider', false)).toThrow();
        expect(() => externalFormInput({ name: ['a', 'b'] }, 'provider', false)).toThrow();
    });
    it('only redirects to the configured fixed UI completion path', () => {
        const original = process.env.EXTERNAL_CONNECTION_UI_RETURN_URL;
        try {
            process.env.EXTERNAL_CONNECTION_UI_RETURN_URL = 'http://localhost:5173/admin/core/solid-core/external-connection/oauth-complete';
            expect(externalUiReturnUrl(1)).toBe('http://localhost:5173/admin/core/solid-core/external-connection/oauth-complete?connectionId=1');
            for (const invalid of ['http://example.com/admin/core/solid-core/external-connection/oauth-complete', 'https://example.com/other', 'https://example.com/admin/core/solid-core/external-connection/oauth-complete?next=evil']) {
                process.env.EXTERNAL_CONNECTION_UI_RETURN_URL = invalid;
                expect(externalUiReturnUrl(1)).toBeNull();
            }
        } finally {
            if (original === undefined) delete process.env.EXTERNAL_CONNECTION_UI_RETURN_URL;
            else process.env.EXTERNAL_CONNECTION_UI_RETURN_URL = original;
        }
    });
});
