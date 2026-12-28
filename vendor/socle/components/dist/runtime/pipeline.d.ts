import type { ComponentRunRequest, ComponentRunResult, ExecutorDefinition } from './executor.js';
export type SubComponentRunner = (componentId: string, request: ComponentRunRequest) => Promise<ComponentRunResult>;
export declare function createPipelineExecutor(runSubComponent: SubComponentRunner): ExecutorDefinition;
