import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/** API documentation DTOs. Services validate input explicitly rather than implicitly coercing secrets. */
export class CreateExternalConnectionProviderDto {
    @ApiProperty() name: string;
    @ApiPropertyOptional({ description: "Immutable unique user key, generated from name if omitted" }) slug?: string;
    @ApiProperty({ example: 'google' }) code: string;
    @ApiPropertyOptional() description?: string;
    @ApiPropertyOptional({ enum: ['oauth2_authorization_code', 'api_key'], isArray: true, default: ['oauth2_authorization_code'], description: 'Methods connections may use. The OAuth fields are required only when OAuth is allowed.' }) authenticationTypes?: string[];
    @ApiPropertyOptional() clientId?: string;
    @ApiPropertyOptional({ writeOnly: true }) clientSecret?: string;
    @ApiPropertyOptional() authorizationUrl?: string;
    @ApiPropertyOptional() tokenUrl?: string;
    @ApiPropertyOptional() revocationUrl?: string;
    @ApiPropertyOptional({ description: 'Provider account identity endpoint' }) profileUrl?: string;
    @ApiProperty() baseUrl: string;
    @ApiPropertyOptional({ example: 'openid email' }) scopes?: string;
    @ApiPropertyOptional({ default: true }) isActive?: boolean;
}
export class UpdateExternalConnectionProviderDto {
    @ApiPropertyOptional() name?: string;
    @ApiPropertyOptional() description?: string;
    @ApiPropertyOptional() isActive?: boolean;
    @ApiPropertyOptional({ enum: ['oauth2_authorization_code', 'api_key'], isArray: true, description: 'Turning a method off stops its connections at once.' }) authenticationTypes?: string[];
    @ApiPropertyOptional({ writeOnly: true }) clientSecret?: string;
}
export class CreateExternalConnectionDto {
    @ApiProperty() name: string;
    @ApiPropertyOptional({ description: "Immutable unique user key, generated from name if omitted" }) slug?: string;
    @ApiProperty() providerId: number;
    @ApiPropertyOptional({ enum: ['personal', 'shared'], default: 'personal' }) ownershipType?: string;
    @ApiPropertyOptional({ enum: ['oauth2_authorization_code', 'api_key'], description: 'Required when the provider allows more than one method. Cannot be changed later.' }) authenticationType?: string;
}
export class UpdateExternalConnectionDto {
    @ApiProperty() name: string;
}
export class SetExternalCredentialDto {
    @ApiProperty({ writeOnly: true, description: 'Key or token issued by the external provider' }) secret: string;
    @ApiPropertyOptional({ format: 'date-time', description: 'When the key stops working, if known' }) expiresAt?: string;
    @ApiPropertyOptional({ type: 'object', additionalProperties: { type: 'string' }, example: { site: 'your-company.atlassian.net', email: 'you@example.com' }, description: 'Values the provider needs next to the key. Those left out keep their stored value.' }) fields?: Record<string, string>;
}
