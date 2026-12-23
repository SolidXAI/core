import { IsInt, IsOptional, IsString, Matches, IsNotEmpty, ValidateNested, IsArray, IsNumber } from 'class-validator';
import { Transform, Type } from 'class-transformer';
import arrayTransformer from '../transformers/array-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { UpdateRoleMetadataDto } from 'src/dtos/update-role-metadata.dto';

export class UpdateMenuItemMetadataDto {
    @IsOptional()
    @IsInt()
    id: number;

    @IsNotEmpty()
    @IsOptional()
    @Matches(/[a-z]+(-[a-z]+)*/)
    @IsString()
    @ApiProperty()
    name: string;

    @IsNotEmpty()
    @IsOptional()
    @IsString()
    @ApiProperty()
    displayName: string;

    @IsOptional()
    @IsInt()
    @ApiProperty()
    moduleId: number;

    @IsString()
    @IsOptional()
    @ApiProperty()
    moduleUserKey: string;

    @IsOptional()
    @IsInt()
    @ApiPropertyOptional({ type: Number, nullable: true })
    menuGroupId?: number | null;

    @IsOptional()
    @IsString()
    @ApiPropertyOptional({ type: String, nullable: true })
    menuGroupUserKey?: string | null;

    @IsOptional()
    @IsInt()
    @ApiProperty()
    parentMenuItemId: number;

    @IsString()
    @IsOptional()
    @ApiProperty()
    parentMenuItemUserKey: string;

    @IsOptional()
    @IsInt()
    @ApiProperty()
    actionId: number;

    @IsString()
    @IsOptional()
    @ApiProperty()
    actionUserKey: string;

    @Transform(arrayTransformer)
    @IsOptional()
    @ApiProperty()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => UpdateRoleMetadataDto)
    roles: UpdateRoleMetadataDto[];

    @IsOptional()
    @IsArray()
    @ApiProperty()
    rolesIds: number[];

    @IsString()
    @IsOptional()
    @ApiProperty()
    rolesCommand: string;

    @IsOptional()
    @IsNumber()
    @ApiProperty()
    sequenceNumber: number;

    @IsOptional()
    @IsString()
    @ApiProperty()
    iconName: string;

}