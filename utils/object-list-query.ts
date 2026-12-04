import { isEqual, isPlainObject, snakeCase } from 'lodash';
import { throwBadRequestError } from '../types';

type Query = Record<string, unknown>;
type Field = {
  name: string;
  column: string;
  type: string;
  virtual?: boolean;
  populate?: unknown;
  geom?: unknown;
};
type Fields = Record<
  string,
  string | (Omit<Field, 'name' | 'column'> & { columnName?: string })
>;

const logicalOperators = new Set(['$and', '$or', '$nor']);
const comparisonOperators = new Set([
  '$eq',
  '$ne',
  '$gt',
  '$gte',
  '$lt',
  '$lte',
]);
const geometryDimensions = new Map([
  ['Point', []],
  ['MultiPoint', [1]],
  ['LineString', [2]],
  ['MultiLineString', [1, 2]],
  ['Polygon', [1, 4]],
  ['MultiPolygon', [1, 1, 4]],
]);

export function objectListFields(settings: Fields) {
  const aliases = new Map<string, Field>();

  for (const [name, config] of Object.entries(settings)) {
    const field = typeof config === 'string' ? { type: config } : config;
    const column =
      typeof config === 'string' ? name : config.columnName || name;
    const definition = { ...field, name, column };
    for (const alias of [name, snakeCase(name), column, snakeCase(column)]) {
      aliases.set(alias, definition);
    }
  }

  return aliases;
}

function hasColumn(field?: Field) {
  return field && !field.virtual && field.name !== 'categoryTranslate';
}

function invalid(message: string): never {
  throw throwBadRequestError(message);
}

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    invalid('Invalid JSON in object list parameters');
  }
}

function queryObject(value: unknown): Query {
  if (!isPlainObject(value)) invalid('Expected an object query');
  return value as Query;
}

function isScalar(value: unknown, field: Field): boolean {
  if (value === null) return true;
  if (field.type === 'number') {
    if (typeof value !== 'number' && typeof value !== 'string') return false;
    if (field.name === 'municipalityCode') {
      return (
        /^[-+]?\d+$/.test(String(value).trim()) &&
        Math.abs(Number(value)) <= 2147483647
      );
    }
    return (
      /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i.test(
        String(value).trim()
      ) && Number.isFinite(Number(value))
    );
  }

  return (
    (typeof value === 'string' && !value.includes('\0')) ||
    (typeof value === 'number' && Number.isFinite(value)) ||
    typeof value === 'boolean'
  );
}

function normalizeCondition(
  query: Query,
  fields: Map<string, Field>,
  field?: Field,
  depth = 0
): Query {
  if (depth > 64) invalid('Object query is nested too deeply');

  return Object.fromEntries(
    Object.entries(query).map(([key, value]) => {
      const descend = (condition: unknown, nextField = field) => {
        const obj = queryObject(condition);
        if (!Object.keys(obj).length) invalid('Empty object condition');
        return normalizeCondition(obj, fields, nextField, depth + 1);
      };

      if (logicalOperators.has(key)) {
        if (!Array.isArray(value) || !value.length) {
          invalid('Invalid logical condition');
        }
        return [key, value.map((part) => descend(part))];
      }
      if (key === '$not') {
        if (field && isScalar(value, field)) {
          return [key, value === null ? { $eq: null } : value];
        }
        return [key, descend(value)];
      }

      if (field) {
        const valid = comparisonOperators.has(key)
          ? isScalar(value, field) &&
            (value !== null || key === '$eq' || key === '$ne')
          : key === '$exists'
          ? typeof value === 'boolean'
          : (key === '$in' || key === '$nin') &&
            Array.isArray(value) &&
            value.every((item) => isScalar(item, field));
        if (!valid) invalid('Invalid object field condition');
        return [key, value];
      }

      const nextField = fields.get(key);
      if (!hasColumn(nextField)) invalid('Unknown object query field');
      if (nextField.geom) {
        if (depth) invalid('Geometry must be a top-level query field');
        return [nextField.name, normalizeGeometry(parseJson(value))];
      }

      const condition =
        value === null
          ? { $eq: null }
          : isScalar(value, nextField)
          ? value
          : descend(value, nextField);
      return [nextField.column, condition];
    })
  );
}

function validCoordinates(
  value: unknown,
  minimums: number[],
  ring: boolean
): boolean {
  if (!Array.isArray(value)) return false;
  if (!minimums.length) {
    return (
      value.length >= 2 && value.length <= 4 && value.every(Number.isFinite)
    );
  }
  const [minimum, ...remaining] = minimums;
  return (
    value.length >= minimum &&
    value.every((part) => validCoordinates(part, remaining, ring)) &&
    (!ring ||
      remaining.length > 0 ||
      isEqual(value[0], value[value.length - 1]))
  );
}

function normalizeGeometry(value: unknown, depth = 0): Query | Query[] {
  if (depth > 64) invalid('Object geometry is nested too deeply');
  const nested = (parts: unknown) => {
    if (!Array.isArray(parts) || !parts.length)
      invalid('Invalid object geometry');
    return parts.flatMap<Query>((part) => normalizeGeometry(part, depth + 1));
  };
  if (Array.isArray(value)) return nested(value);

  const { type, coordinates, features, geometry, geometries } =
    queryObject(value);
  if (type === 'Feature') return normalizeGeometry(geometry, depth + 1);
  if (type === 'FeatureCollection') return nested(features);
  if (type === 'GeometryCollection') return nested(geometries);
  const dimensions = typeof type === 'string' && geometryDimensions.get(type);
  if (
    !dimensions ||
    !validCoordinates(
      coordinates,
      dimensions,
      type === 'Polygon' || type === 'MultiPolygon'
    )
  ) {
    invalid('Invalid object geometry');
  }

  // The PostGIS mixin assigns SRID 3346 and embeds GeoJSON in its SQL.
  // Pass only the validated geometry type and numeric positions to that hook.
  return { type, coordinates };
}

export function objectListQuery(
  value: unknown,
  fields: Map<string, Field>
): Query {
  if (value === undefined || value === '') return {};
  return normalizeCondition(queryObject(parseJson(value)), fields);
}

export function objectListFilter(
  value: unknown,
  fields: Map<string, Field>
): Query {
  const { $or, ...filter } = queryObject(parseJson(value));
  const result = objectFilterFields(filter, fields);
  if ($or !== undefined)
    result.$or = objectFilterFields(queryObject($or), fields);
  return result;
}

function objectFilterFields(filter: Query, fields: Map<string, Field>): Query {
  return Object.fromEntries(
    Object.entries(filter).map(([key, value]) => {
      const field = fields.get(key);
      if (!hasColumn(field) || field.geom)
        invalid('Unknown object filter field');
      const condition = isScalar(value, field)
        ? value
        : normalizeCondition(queryObject(value), fields, field);
      if (isPlainObject(condition) && !Object.keys(condition).length) {
        invalid('Empty object filter condition');
      }
      return [field.name, condition];
    })
  );
}

export function objectSearchColumns(
  value: string[],
  fields: Map<string, Field>
) {
  return value.map((key) => {
    const field = fields.get(key);
    if (!hasColumn(field) || field.type !== 'string') {
      invalid('Invalid object search field');
    }
    return snakeCase(field.column);
  });
}

export function validateObjectListParams(
  params: Query,
  fields: Map<string, Field>
) {
  for (const key of ['page', 'pageSize', 'offset', 'limit']) {
    const value = params[key];
    if (value === undefined) continue;
    const min = key === 'offset' || key === 'limit' ? 0 : 1;
    if (
      !(
        typeof value === 'number' ||
        (typeof value === 'string' && value.trim())
      ) ||
      !Number.isSafeInteger(Number(value)) ||
      Number(value) < min
    ) {
      invalid('Invalid object list pagination');
    }
  }
  for (const key of ['fields', 'populate', 'sort']) {
    const value = params[key];
    if (value === undefined) continue;
    const names =
      typeof value === 'string' ? value.trim().split(/[\s,]+/) : value;
    if (
      !Array.isArray(names) ||
      !names.every((name) => {
        if (typeof name !== 'string') return false;
        const field = fields.get(
          key === 'sort' ? name.replace(/^-/, '') : name
        );
        return key === 'populate' ? !!field?.populate : !!field;
      })
    ) {
      invalid('Invalid object list fields');
    }

    if (key !== 'sort')
      params[key] = names.map((name: string) => fields.get(name).name);
  }
}
