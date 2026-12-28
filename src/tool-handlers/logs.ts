import type { ToolHandlerContext, ToolHandlerMap } from './types.js';

export function createLogToolHandlers(context: ToolHandlerContext): ToolHandlerMap {
  const { api } = context;

  return {
    list_logs: async (args) => api.listLogs(args),
    view_log: async (args) => api.viewLog(args.id),
  };
}
