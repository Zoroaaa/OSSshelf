/**
 * index.test.ts — getErrorMessage 的状态码映射
 *
 * 后端未返回错误体时要给出中文动作建议，而不是把 axios/网关英文暴露给用户。
 */

import { describe, expect, it } from 'vitest';
import { getErrorMessage } from './index';

const httpError = (status: number, data?: unknown) => ({ response: { status, data } });

describe('getErrorMessage', () => {
  it('后端错误消息优先于状态码映射', () => {
    expect(getErrorMessage(httpError(403, { error: { message: '该文件已加密' } }))).toBe('该文件已加密');
  });

  it('无错误体时按状态码给出中文提示', () => {
    expect(getErrorMessage(httpError(401))).toBe('登录已过期，请重新登录');
    expect(getErrorMessage(httpError(403))).toBe('没有权限执行此操作');
    expect(getErrorMessage(httpError(404))).toBe('目标不存在或已被删除');
    expect(getErrorMessage(httpError(409))).toBe('名称或状态冲突，请修改后重试');
    expect(getErrorMessage(httpError(429))).toBe('操作过于频繁，请稍后重试');
    expect(getErrorMessage(httpError(413))).toBe('文件过大，请压缩或分片后重试');
  });

  it('未知 5xx 统一兜底为服务异常', () => {
    expect(getErrorMessage(httpError(500))).toBe('服务器开小差了，请稍后重试');
    expect(getErrorMessage(httpError(599))).toBe('服务器开小差了，请稍后重试');
  });

  it('超时与断网按 axios 错误码提示', () => {
    expect(getErrorMessage({ code: 'ECONNABORTED', message: 'timeout of 10000ms exceeded' })).toBe(
      '网络较慢，请求超时，请稍后重试'
    );
    expect(getErrorMessage({ code: 'ERR_NETWORK', message: 'Network Error' })).toBe(
      '网络连接失败，请检查网络后重试'
    );
  });

  it('无法识别时使用 fallback', () => {
    expect(getErrorMessage(undefined, '保存失败')).toBe('保存失败');
    expect(getErrorMessage({ response: { status: 418 } }, '保存失败')).toBe('保存失败');
  });
});
