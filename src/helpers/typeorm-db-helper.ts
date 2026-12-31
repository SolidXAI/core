import { ColumnOptions } from "typeorm";
import { DatasourceType } from "src/dtos/create-model-metadata.dto";

const LONG_TEXT_MAP: Record<DatasourceType, ColumnOptions> = {
    [DatasourceType.postgres]: { type: "text" },
    [DatasourceType.mssql]: { type: "nvarchar", length: "max" },
    [DatasourceType.mysql]: { type: "longtext" },
    [DatasourceType.mariadb]: { type: "longtext" },
    [DatasourceType.oracle]: { type: "clob" },
};

// For simple-json columns that may contain large payloads: on MySQL/MariaDB the default
// TEXT backing store is limited to 64 KB, so we override the type to longtext and supply
// an explicit JSON transformer so TypeORM still serialises/deserialises correctly.
const SIMPLE_JSON_LARGE_TEXT_MAP: Record<DatasourceType, ColumnOptions> = {
    [DatasourceType.postgres]: {},
    [DatasourceType.mssql]: {},
    [DatasourceType.mysql]: {
        type: "longtext",
        transformer: {
            to: (value: any) => (value !== undefined && value !== null ? JSON.stringify(value) : value),
            from: (value: any) => (value !== null && value !== undefined ? JSON.parse(value) : value),
        },
    },
    [DatasourceType.mariadb]: {
        type: "longtext",
        transformer: {
            to: (value: any) => (value !== undefined && value !== null ? JSON.stringify(value) : value),
            from: (value: any) => (value !== null && value !== undefined ? JSON.parse(value) : value),
        },
    },
    [DatasourceType.oracle]: { type: "clob" },
};

// For existing "varchar" columns that need long values. PostgreSQL varchar already has no length limit, so it stays as is:
// changing it to "text" would make TypeORM drop and re-add the column. On SQL Server a plain varchar is only 255 characters.
const UNLIMITED_VARCHAR_MAP: Record<DatasourceType, ColumnOptions> = {
    [DatasourceType.postgres]: { type: "varchar" },
    [DatasourceType.mssql]: { type: "nvarchar", length: "max" },
    [DatasourceType.mysql]: { type: "varchar" },
    [DatasourceType.mariadb]: { type: "varchar" },
    [DatasourceType.oracle]: { type: "varchar" },
};

const DECIMAL_MAP: Record<DatasourceType, ColumnOptions> = {
    [DatasourceType.postgres]: { type: "float4" },
    [DatasourceType.mssql]: { type: "float" },
    [DatasourceType.mysql]: { type: "float" },
    [DatasourceType.mariadb]: { type: "float" },
    [DatasourceType.oracle]: { type: "float" },
};

const BOOLEAN_MAP: Record<DatasourceType, ColumnOptions> = {
    [DatasourceType.postgres]: { type: "boolean" },
    [DatasourceType.mssql]: { type: "bit" },
    [DatasourceType.mysql]: { type: "boolean" },
    [DatasourceType.mariadb]: { type: "boolean" },
    [DatasourceType.oracle]: { type: "number", precision: 1 },
};

// Oracle has no bigint type; number(19,0) holds the same range.
const BIGINT_MAP: Record<DatasourceType, ColumnOptions> = {
    [DatasourceType.postgres]: { type: "bigint" },
    [DatasourceType.mssql]: { type: "bigint" },
    [DatasourceType.mysql]: { type: "bigint" },
    [DatasourceType.mariadb]: { type: "bigint" },
    [DatasourceType.oracle]: { type: "number", precision: 19, scale: 0 },
};

const DATE_TIME_MAP: Record<DatasourceType, ColumnOptions> = {
    [DatasourceType.postgres]: { type: "timestamp" },
    [DatasourceType.mssql]: { type: "datetime2" },
    [DatasourceType.mysql]: { type: "datetime" },
    [DatasourceType.mariadb]: { type: "datetime" },
    [DatasourceType.oracle]: { type: "timestamp" },
};

const DATE_TIME_WITH_TIMEZONE_MAP: Record<DatasourceType, ColumnOptions> = {
    [DatasourceType.postgres]: { type: "timestamptz" },
    [DatasourceType.mssql]: { type: "datetimeoffset" },
    [DatasourceType.mysql]: { type: "datetime" },
    [DatasourceType.mariadb]: { type: "datetime" },
    [DatasourceType.oracle]: { type: "timestamp with time zone" },
};

const solidCoreDbType: DatasourceType =
    Object.values(DatasourceType).includes(process.env.SOLID_CORE_DB_TYPE as DatasourceType)
        ? (process.env.SOLID_CORE_DB_TYPE as DatasourceType)
        : DatasourceType.postgres;

// Must use ANSI CAST() syntax — not Postgres-specific `::text` — because TypeORM's
// replacePropertyNamesForTheWholeQuery regex treats ':' as part of the property name,
// so `alias.col::text` is parsed as property `col::text` (no match → no column substitution).
export function buildCastToText(driver: string, colExpr: string): string {
    switch (driver) {
        case DatasourceType.mssql:
            return `CAST(${colExpr} AS NVARCHAR(MAX))`;
        case DatasourceType.mysql:
        case DatasourceType.mariadb:
            return `CAST(${colExpr} AS CHAR)`;
        default:
            return `CAST(${colExpr} AS TEXT)`;
    }
}

/**
 * Column options for the database that SolidX Core runs on. Each case below is one of:
 * - Built-in: a real SolidX field type, listed in `SolidFieldType` (create-field-metadata.dto.ts).
 * - Pseudo: not a SolidX field type. It exists only here, for Core entities whose column must differ per database,
 *   so do not use it as a field's type in module metadata.
 */
export function getColumnType(solidType: string): ColumnOptions {
    switch (solidType) {
        // Built-in SolidX field type.
        case "longText":
        // Built-in SolidX field type.
        case "richText":
            return LONG_TEXT_MAP[solidCoreDbType];

        // Pseudo type: an existing varchar column that needs long values. Stays varchar on PostgreSQL, nvarchar(max) on SQL Server.
        case "unlimitedVarchar":
            return UNLIMITED_VARCHAR_MAP[solidCoreDbType];

        // Pseudo type: a TypeORM simple-json column with large payloads. Becomes longtext on MySQL/MariaDB. Not the built-in "json" type.
        case "simpleJsonLargeText":
            return SIMPLE_JSON_LARGE_TEXT_MAP[solidCoreDbType];

        // Built-in SolidX field type.
        case "decimal":
            return DECIMAL_MAP[solidCoreDbType];

        // Built-in SolidX field type.
        case "boolean":
            return BOOLEAN_MAP[solidCoreDbType];

        // Built-in SolidX field type.
        case "bigint":
            return BIGINT_MAP[solidCoreDbType];

        // Built-in SolidX field type.
        case "datetime":
            return DATE_TIME_MAP[solidCoreDbType];

        // Pseudo type: a date and time stored with its time zone. The built-in "datetime" type has no time zone.
        case "datetimeWithTimezone":
            return DATE_TIME_WITH_TIMEZONE_MAP[solidCoreDbType];

        // Any other type, built-in or not: no override, so the options set on the entity's @Column apply.
        default:
            return {};
    }
}

export function getCurrentTimestampDefault(): string {
    switch (solidCoreDbType) {
        case DatasourceType.mssql:
            return "SYSDATETIMEOFFSET()";
        case DatasourceType.mysql:
        case DatasourceType.mariadb:
            return "CURRENT_TIMESTAMP";
        default:
            return "now()";
    }
}
