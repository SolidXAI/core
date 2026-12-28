import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/** API documentation DTOs. Services validate input explicitly rather than implicitly coercing secrets. */
export class CreateExternalConnectionProviderDto {
    @ApiProperty() name: string;
    @ApiPropertyOptional({ description: "Immutable unique user key, generated from name if omitted" }) slug?: string;
    @ApiProperty({ example: 'google' }) code: string;
    @ApiPropertyOptional() description?: string;
    @ApiPropertyOptional({ enum: ['oauth2_authorization_code'], default: 'oauth2_authorization_code' }) authenticationType?: string;
    @ApiProperty() clientId: string;
    @ApiProperty({ writeOnly: true }) clientSecret: string;
    @ApiProperty() authorizationUrl: string;
    @ApiProperty() tokenUrl: string;
    @ApiPropertyOptional() revocationUrl?: string;
    @ApiProperty({ description: 'Provider account identity endpoint' }) profileUrl: string;
    @ApiProperty() baseUrl: string;
    @ApiProperty({ example: 'openid email' }) scopes: string;
    @ApiPropertyOptional({ default: true }) isActive?: boolean;
}
export class UpdateExternalConnectionProviderDto {
    @ApiPropertyOptional() name?: string;
    @ApiPropertyOptional() description?: string;
    @ApiPropertyOptional() isActive?: boolean;
    @ApiPropertyOptional({ writeOnly: true }) clientSecret?: string;
}
export class CreateExternalConnectionDto {
    @ApiProperty() name: string;
    @ApiPropertyOptional({ description: "Immutable unique user key, generated from name if omitted" }) slug?: string;
    @ApiProperty() providerId: number;
    @ApiPropertyOptional({ enum: ['personal', 'shared'], default: 'personal' }) ownershipType?: string;
}
export class UpdateExternalConnectionDto {
    @ApiProperty() name: string;
}
