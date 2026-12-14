import { HttpError } from './http.js';

const fail = (field, message) => {
  throw new HttpError(422, 'VALIDATION_ERROR', '请检查表单填写', { [field]: message });
};

export function text(value, field, { min = 1, max = 200, required = true } = {}) {
  if (value === undefined || value === null) {
    if (required) fail(field, '此项为必填');
    return null;
  }
  if (typeof value !== 'string') fail(field, '格式不正确');
  const trimmed = value.trim();
  if (required && trimmed.length < min) fail(field, `至少需要 ${min} 个字符`);
  if (trimmed.length > max) fail(field, `不能超过 ${max} 个字符`);
  return trimmed;
}

export function optionalText(value, field, options = {}) {
  if (value === undefined || value === null || value === '') return null;
  return text(value, field, { ...options, required: false, min: options.min ?? 0 });
}

export function oneOf(value, field, allowed, fallback = undefined) {
  if (value === undefined || value === null || value === '') {
    if (fallback !== undefined) return fallback;
    fail(field, '此项为必填');
  }
  if (!allowed.includes(value)) fail(field, '取值不合法');
  return value;
}

export function integer(value, field, { min = 0, max = Number.MAX_SAFE_INTEGER, fallback } = {}) {
  if (value === undefined || value === null || value === '') {
    if (fallback !== undefined) return fallback;
    fail(field, '此项为必填');
  }
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) fail(field, '必须是有效数字');
  return n;
}

export function isoDate(value, field, { required = false } = {}) {
  if (value === undefined) {
    if (required) fail(field, '此项为必填');
    return null;
  }
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(field, '日期格式应为 YYYY-MM-DD');
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) fail(field, '日期无效');
  return value;
}

export function email(value, field = 'email') {
  const v = text(value, field, { min: 5, max: 120 });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) fail(field, '邮箱格式不正确');
  return v.toLowerCase();
}

export function password(value, field = 'password', { min = 8 } = {}) {
  if (typeof value !== 'string' || value.length < min) fail(field, `密码至少 ${min} 位`);
  if (value.length > 128) fail(field, '密码过长');
  return value;
}