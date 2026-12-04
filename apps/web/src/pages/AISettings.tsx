/**
 * AISettings.tsx
 * AI 配置管理中心
 *
 * 功能:
 * - 模型配置管理（Workers AI / OpenAI兼容API）
 * - 向量索引管理（批量索引/单文件索引）
 * - AI摘要批量生成
 * - AI标签+描述批量生成
 * - 统计数据展示
 * - PC端 + 移动端响应式适配
 */

import { useState, useEffect, useMemo } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  Cpu,
  Plus,
  AlertCircle,
  Loader2,
  RefreshCw,
  CheckCircle,
  MessageSquare,
  Zap,
  Database,
  Layers,
  Sliders,
  X,
  FileText,
  Sparkles,
  XCircle,
  ChevronDown,
  BarChart3,
  Trash2,
  PlayCircle,
  Settings2,
} from 'lucide-react';
import { AppDialog } from '@/components/ui/AppDialog';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/useToast';
import { confirmAction } from '@/components/ui/useConfirm';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import {
  CatalogSnapshotCard,
  FeatureModelsTab,
  ModelCard,
  ModelRankingCard,
  ModelFormModal,
  ProviderCatalogPanel,
  ProviderConnectionModal,
  ProviderWorkersAiSection,
  IndexProcessingTab,
  VectorsTable,
  SystemConfigPanel,
} from '@/components/ai/settings';
import { ModelProbeDialog } from '@/components/ai/settings/ModelProbeDialog';
import { UsageTab } from '@/components/ai/settings/UsageTab';
import {
  aiApi,
  type AiModel,
  type AiProviderConnection,
  type AiProviderPreset,
  type AiWorkersAiCatalogModel,
} from '@/services/api';
import type { AIIndexTask, AISummarizeTask, AITagsTask, AIIndexStats } from '@/services/api';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/stores/auth';
import { formatBytes, getErrorMessage } from '@/utils';

type TabType = 'models' | 'providers' | 'features' | 'index' | 'vectors' | 'memory' | 'usage' | 'advanced';

export function AISettings() {
  const { tab: urlTab } = useParams<{ tab?: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { user } = useAuthStore();
  const isAdmin = user?.role === 'admin';

  const [activeTab, setActiveTab] = useState<TabType>((urlTab as TabType) || 'models');
  const [showAddModal, setShowAddModal] = useState(false);

  // 系统配置为管理员专属；普通用户直接访问 ?tab=advanced 时回落到模型页
  useEffect(() => {
    if (user && !isAdmin && activeTab === 'advanced') {
      setActiveTab('models');
    }
  }, [user, isAdmin, activeTab]);

  const handleTabChange = (tabId: TabType) => {
    setActiveTab(tabId);
    if (tabId !== 'providers') setShowWorkersAiCatalog(false);
    navigate(`/ai-settings/${tabId}`, { replace: true });
  };
  const [providerModal, setProviderModal] = useState<{
    preset?: AiProviderPreset;
    connection?: AiProviderConnection;
  } | null>(null);
  const [showWorkersAiCatalog, setShowWorkersAiCatalog] = useState(false);
  const [editingModel, setEditingModel] = useState<AiModel | null>(null);
  const [expandedModelId, setExpandedModelId] = useState<string | null>(null);
  const [probeOpen, setProbeOpen] = useState(false);

  const [task, setTask] = useState<AIIndexTask | null>(null);
  const [summarizeTask, setSummarizeTask] = useState<AISummarizeTask | null>(null);
  const [tagsTask, setTagsTask] = useState<AITagsTask | null>(null);
  const [stats, setStats] = useState<AIIndexStats | null>(null);
  const [isStarting, setIsStarting] = useState(false);
  const [isStartingSummarize, setIsStartingSummarize] = useState(false);
  const [isStartingTags, setIsStartingTags] = useState(false);
  const [showConfirmDialog, setShowConfirmDialog] = useState(false);

  const [featureConfig, setFeatureConfig] = useState<{
    summary: string | null;
    imageCaption: string | null;
    imageTag: string | null;
    rename: string | null;
    ocr: string | null;
  } | null>(null);
  const [isSavingConfig, setIsSavingConfig] = useState(false);

  const [vectorPage, setVectorPage] = useState(1);
  const [deletingVectorId, setDeletingVectorId] = useState<string | null>(null);
  const [selectedVectorIds, setSelectedVectorIds] = useState<Set<string>>(new Set());
  const [isVectorBatchDeleting, setIsVectorBatchDeleting] = useState(false);

  const [memoryTypeFilter, setMemoryTypeFilter] = useState<string>('');
  const [memoryPage, setMemoryPage] = useState(1);
  const [deletingMemoryId, setDeletingMemoryId] = useState<string | null>(null);
  const [selectedMemoryIds, setSelectedMemoryIds] = useState<Set<string>>(new Set());
  const [isMemoryBatchDeleting, setIsMemoryBatchDeleting] = useState(false);

  const { data: models = [], isLoading: modelsLoading } = useQuery({
    queryKey: ['ai-models'],
    queryFn: () => aiApi.config.getModels().then((r) => r.data.data ?? []),
    staleTime: 30000,
  });

  // 外部榜单快照是构建产物；这里只读展示，不触发任何抓取。
  const { data: modelRankings } = useQuery({
    queryKey: ['ai-model-rankings'],
    queryFn: () => aiApi.config.getModelRankings().then((r) => r.data.data),
    staleTime: 5 * 60 * 1000,
  });
  const rankingByModel = new Map(
    (modelRankings?.matches ?? []).map((item) => [item.modelRowId, item.ranking])
  );

  const { data: visionModels = [] } = useQuery({
    queryKey: ['ai-models', 'vision'],
    queryFn: () => aiApi.config.getModels('vision').then((r) => r.data.data ?? []),
    staleTime: 30000,
  });

  const modelCapabilityMap: Record<
    string,
    'chat' | 'vision' | 'embedding' | 'transcription' | 'rerank'
  > = {
    'ai.default_model.chat': 'chat',
    'ai.default_model.vision': 'vision',
    'ai.default_model.embedding': 'embedding',
    'ai.default_model.transcription': 'transcription',
    'ai.agent.compaction_model': 'chat',
    'ai.rag.rerank_model': 'rerank',
  };

  const { data: status } = useQuery({
    queryKey: ['ai-config-status'],
    queryFn: () => aiApi.config.getStatus().then((r) => r.data.data),
    staleTime: 30000,
  });

  const { data: providerCatalog } = useQuery({
    queryKey: ['ai-provider-catalog'],
    queryFn: () => aiApi.config.getProviders().then((r) => r.data.data),
    staleTime: 60_000,
  });
  const providerPresets = providerCatalog?.presets ?? [];
  const providerConnections = providerCatalog?.connections ?? [];

  // models.dev 全量供应商目录：新建时可直接选取，运行时快照/内置快照由后端兜底
  const { data: catalogProviders } = useQuery({
    queryKey: ['ai-catalog-providers'],
    queryFn: () => aiApi.config.getCatalogProviders().then((r) => r.data.data ?? []),
    staleTime: 5 * 60_000,
  });

  const { data: workersCatalog } = useQuery({
    queryKey: ['workers-ai-catalog'],
    queryFn: () => aiApi.config.getWorkersAiModels().then((r) => r.data.data),
    staleTime: 5 * 60_000,
  });
  const workersAiModels = workersCatalog?.models ?? [];
  const providersData = { workersAiModels };

  const {
    data: systemConfigs = [],
    isLoading: configLoading,
    refetch: refetchSystemConfig,
  } = useQuery({
    queryKey: ['ai-system-config'],
    queryFn: () => aiApi.config.getSystemConfig().then((r) => r.data.data ?? []),
    staleTime: 30000,
    enabled: isAdmin,
  });

  // 全局回退模型由管理员维护；功能模型页把它作为额外可选来源展示
  const fallbackModelIds = useMemo(() => {
    const item = systemConfigs.find((config) => config.key === 'ai.model.fallback_models');
    if (!item) return [];
    try {
      const parsed: unknown = JSON.parse(item.jsonValue ?? item.defaultValue ?? '[]');
      return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string') : [];
    } catch {
      return [];
    }
  }, [systemConfigs]);

  const createMutation = useMutation({
    mutationFn: (data: Parameters<typeof aiApi.config.createModel>[0]) => aiApi.config.createModel(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ai-models'] });
      queryClient.invalidateQueries({ queryKey: ['ai-config-status'] });
      queryClient.invalidateQueries({ queryKey: ['ai-provider-catalog'] });
      setShowAddModal(false);
    },
    // 创建失败时给出反馈，避免静默失败
    onError: (err) =>
      toast({ title: err instanceof Error ? err.message : '操作失败', variant: 'destructive' }),
  });

  const updateMutation = useMutation({
    mutationFn: ({ modelId, data }: { modelId: string; data: Parameters<typeof aiApi.config.updateModel>[1] }) =>
      aiApi.config.updateModel(modelId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ai-models'] });
      queryClient.invalidateQueries({ queryKey: ['ai-config-status'] });
      queryClient.invalidateQueries({ queryKey: ['ai-provider-catalog'] });
      setEditingModel(null);
    },
    // 更新失败时给出反馈
    onError: (err) =>
      toast({ title: err instanceof Error ? err.message : '操作失败', variant: 'destructive' }),
  });

  const deleteMutation = useMutation({
    mutationFn: (modelId: string) => aiApi.config.deleteModel(modelId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ai-models'] });
      queryClient.invalidateQueries({ queryKey: ['ai-config-status'] });
      queryClient.invalidateQueries({ queryKey: ['ai-provider-catalog'] });
    },
    // 删除失败时给出反馈
    onError: (err) =>
      toast({ title: err instanceof Error ? err.message : '操作失败', variant: 'destructive' }),
  });

  const deleteProviderMutation = useMutation({
    mutationFn: ({ providerId, cascade }: { providerId: string; cascade: boolean }) =>
      aiApi.config.deleteProvider(providerId, cascade),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ai-provider-catalog'] });
      queryClient.invalidateQueries({ queryKey: ['ai-models'] });
      queryClient.invalidateQueries({ queryKey: ['ai-config-status'] });
    },
    onError: (error) => {
      toast({
        title: '删除供应商失败',
        description: error instanceof Error ? error.message : '请稍后重试',
        variant: 'destructive',
      });
    },
  });

  const invalidateProviderData = () => {
    queryClient.invalidateQueries({ queryKey: ['ai-provider-catalog'] });
    queryClient.invalidateQueries({ queryKey: ['ai-models'] });
    queryClient.invalidateQueries({ queryKey: ['ai-config-status'] });
  };

  const {
    data: vectorsData,
    isLoading: isLoadingVectors,
    error: vectorsError,
    refetch: refetchVectors,
  } = useQuery({
    queryKey: ['ai-vectors', vectorPage],
    queryFn: () => aiApi.getVectors({ page: vectorPage, pageSize: 20 }).then((r) => r.data.data),
    staleTime: 30000,
  });

  const deleteVectorMutation = useMutation({
    mutationFn: (fileId: string) => aiApi.deleteIndex(fileId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ai-vectors'] });
      setDeletingVectorId(null);
    },
    onError: (err) => {
      setDeletingVectorId(null);
      // 向量删除失败时给出反馈
      toast({ title: err instanceof Error ? err.message : '操作失败', variant: 'destructive' });
    },
  });

  const handleDeleteVector = async (fileId: string, fileName: string) => {
    // 删除单个向量索引属于可恢复的局部操作，用 warn 级确认
    const ok = await confirmAction({
      title: '删除向量索引？',
      description: `将删除文件「${fileName}」的向量索引，源文件不受影响。`,
      level: 'warn',
      confirmText: '删除',
    });
    if (!ok) return;
    setDeletingVectorId(fileId);
    deleteVectorMutation.mutate(fileId);
  };

  const toggleVectorSelect = (fileId: string) => {
    setSelectedVectorIds((prev) => {
      const next = new Set(prev);
      if (next.has(fileId)) next.delete(fileId);
      else next.add(fileId);
      return next;
    });
  };

  const toggleVectorSelectAll = (fileIds: string[], selected: boolean) => {
    setSelectedVectorIds((prev) => {
      const next = new Set(prev);
      for (const id of fileIds) {
        if (selected) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };

  const handleDeleteSelectedVectors = async () => {
    const count = selectedVectorIds.size;
    if (count === 0) return;
    // 批量删除向量索引不影响源文件，warn 级即可
    const ok = await confirmAction({
      title: `删除选中的 ${count} 个向量索引？`,
      description: '将删除选中文件的向量索引，源文件不受影响。',
      level: 'warn',
      confirmText: '删除',
    });
    if (!ok) return;

    setIsVectorBatchDeleting(true);
    try {
      await aiApi.deleteVectorsBatch(Array.from(selectedVectorIds));
      setSelectedVectorIds(new Set());
      await refetchVectors();
      await fetchStats();
      toast({ title: '已删除', description: `共删除 ${count} 个向量索引` });
    } catch (error) {
      toast({
        title: '批量删除失败',
        description: error instanceof Error ? error.message : '请稍后重试',
        variant: 'destructive',
      });
    } finally {
      setIsVectorBatchDeleting(false);
    }
  };

  const handleClearAllVectors = async () => {
    // 清空整个向量库影响范围大，用 critical 级并要求输入「清空」二次确认
    const ok = await confirmAction({
      title: '清空向量库？',
      description: '将删除全部文件的向量索引并重置索引状态，源文件不受影响。',
      level: 'critical',
      confirmText: '清空向量库',
      impact: '全部文件的向量索引将被删除，索引状态重置，操作不可恢复（源文件不受影响）。',
      requireInput: '清空',
    });
    if (!ok) return;

    setIsVectorBatchDeleting(true);
    try {
      const response = await aiApi.deleteAllVectors();
      setSelectedVectorIds(new Set());
      setVectorPage(1);
      await refetchVectors();
      await fetchStats();
      toast({ title: '向量库已清空', description: `共清理 ${response.data.data?.deleted ?? 0} 个文件` });
    } catch (error) {
      toast({
        title: '清空失败',
        description: error instanceof Error ? error.message : '请稍后重试',
        variant: 'destructive',
      });
    } finally {
      setIsVectorBatchDeleting(false);
    }
  };

  const toggleMemorySelect = (memoryId: string) => {
    setSelectedMemoryIds((prev) => {
      const next = new Set(prev);
      if (next.has(memoryId)) next.delete(memoryId);
      else next.add(memoryId);
      return next;
    });
  };

  const handleDeleteSelectedMemories = async () => {
    const count = selectedMemoryIds.size;
    if (count === 0) return;
    // 批量删除记忆，warn 级确认
    const ok = await confirmAction({
      title: `删除选中的 ${count} 条记忆？`,
      description: '选中的记忆将被永久删除，操作不可恢复。',
      level: 'warn',
      confirmText: '删除',
    });
    if (!ok) return;

    setIsMemoryBatchDeleting(true);
    try {
      await aiApi.memories.deleteMany(Array.from(selectedMemoryIds));
      setSelectedMemoryIds(new Set());
      queryClient.invalidateQueries({ queryKey: ['ai-memories'] });
      toast({ title: '已删除', description: `共删除 ${count} 条记忆` });
    } catch (error) {
      toast({
        title: '批量删除失败',
        description: error instanceof Error ? error.message : '请稍后重试',
        variant: 'destructive',
      });
    } finally {
      setIsMemoryBatchDeleting(false);
    }
  };

  const handleClearAllMemories = async () => {
    // 清空全部记忆不可恢复，critical 级并要求输入「清空」二次确认
    const ok = await confirmAction({
      title: '清空全部记忆？',
      description: '将删除全部记忆数据，该操作不可恢复。',
      level: 'critical',
      confirmText: '清空记忆',
      impact: '全部记忆数据将被永久删除，无法恢复。',
      requireInput: '清空',
    });
    if (!ok) return;

    setIsMemoryBatchDeleting(true);
    try {
      const response = await aiApi.memories.deleteAll();
      setSelectedMemoryIds(new Set());
      queryClient.invalidateQueries({ queryKey: ['ai-memories'] });
      toast({ title: '记忆已清空', description: `共清理 ${response.data.data?.deleted ?? 0} 条` });
    } catch (error) {
      toast({
        title: '清空失败',
        description: error instanceof Error ? error.message : '请稍后重试',
        variant: 'destructive',
      });
    } finally {
      setIsMemoryBatchDeleting(false);
    }
  };

  // 向量索引详情相关状态
  const [sampleData, setSampleData] = useState<any>(null);
  const [showDetailModal, setShowDetailModal] = useState(false);
  const [, setLoadingDetail] = useState(false);
  const [isReindexing, setIsReindexing] = useState(false);

  const handleViewDetail = async (fileId: string) => {
    setLoadingDetail(true);
    try {
      const res = await aiApi.getIndexSample(fileId);
      setSampleData(res.data.data);
      setShowDetailModal(true);
    } catch {
      toast({ title: '加载失败', description: '无法获取向量索引详情', variant: 'destructive' });
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleReindexDetail = async () => {
    const fileId = sampleData?.file?.id;
    if (!fileId) return;
    setIsReindexing(true);
    try {
      await aiApi.reindexFile(fileId);
      toast({ title: '索引任务已提交', description: '完成后重新打开详情即可看到最新索引内容' });
    } catch (error) {
      toast({ title: '提交失败', description: getErrorMessage(error), variant: 'destructive' });
    } finally {
      setIsReindexing(false);
    }
  };

  const [testResult, setTestResult] = useState<{
    modelId: string;
    valid: boolean;
    response?: string;
    latencyMs?: number;
    error?: string;
  } | null>(null);

  const testModelMutation = useMutation({
    mutationFn: async (data: { modelId?: string; providerId?: string }) => {
      const result = await aiApi.config.testModel(data);
      const dataResult = result.data.data;
      return {
        modelId: data.modelId || 'temp',
        valid: dataResult?.valid ?? false,
        response: dataResult?.response,
        latencyMs: dataResult?.latencyMs,
        error: dataResult?.error,
      };
    },
    onSuccess: (data) => {
      setTestResult(data);
    },
    // 测试请求本身失败时给出反馈
    onError: (err) =>
      toast({ title: err instanceof Error ? err.message : '操作失败', variant: 'destructive' }),
  });

  const { data: featureConfigData } = useQuery({
    queryKey: ['ai-feature-config'],
    queryFn: () => aiApi.config.getFeatureConfig().then((r) => r.data.data),
    staleTime: 30000,
  });

  useEffect(() => {
    if (featureConfigData) {
      setFeatureConfig(featureConfigData as typeof featureConfig);
    }
  }, [featureConfigData]);

  const saveFeatureConfigMutation = useMutation({
    mutationFn: (data: typeof featureConfig) =>
      aiApi.config.saveFeatureConfig(data as Parameters<typeof aiApi.config.saveFeatureConfig>[0]),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ai-feature-config'] });
    },
    // 保存失败时服务端仍是旧值，重新拉取回滚下拉，避免看起来"改了但不生效"
    onError: (err) => {
      toast({ title: err instanceof Error ? err.message : '操作失败', variant: 'destructive' });
      queryClient.invalidateQueries({ queryKey: ['ai-feature-config'] });
    },
  });

  const updateSystemConfigMutation = useMutation({
    mutationFn: ({ key, value }: { key: string; value: unknown }) => aiApi.config.updateSystemConfig(key, value),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ai-system-config'] });
    },
    // 系统配置更新失败时给出反馈
    onError: (err) =>
      toast({ title: err instanceof Error ? err.message : '操作失败', variant: 'destructive' }),
  });

  const resetSystemConfigMutation = useMutation({
    mutationFn: (key: string) => aiApi.config.resetSystemConfig(key),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ai-system-config'] });
    },
    // 系统配置重置失败时给出反馈
    onError: (err) =>
      toast({ title: err instanceof Error ? err.message : '操作失败', variant: 'destructive' }),
  });

  const { data: memoriesData, isLoading: isLoadingMemories } = useQuery({
    queryKey: ['ai-memories', memoryTypeFilter, memoryPage],
    queryFn: () =>
      aiApi.memories
        .list({ type: memoryTypeFilter || undefined, limit: 20, offset: (memoryPage - 1) * 20 })
        .then((r) => r.data.data),
    staleTime: 30000,
  });

  const deleteMemoryMutation = useMutation({
    mutationFn: (memoryId: string) => aiApi.memories.delete(memoryId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ai-memories'] });
      setDeletingMemoryId(null);
    },
    onError: (err) => {
      setDeletingMemoryId(null);
      // 记忆删除失败时给出反馈
      toast({ title: err instanceof Error ? err.message : '操作失败', variant: 'destructive' });
    },
  });

  const cancelTaskMutation = useMutation({
    mutationFn: (type: 'index' | 'summarize' | 'tags') => {
      if (type === 'index') return aiApi.cancelIndexTask();
      if (type === 'summarize') return aiApi.cancelSummarizeTask();
      return aiApi.cancelTagsTask();
    },
    onSuccess: () => {
      fetchAllTaskStatus();
      fetchStats();
    },
    // 取消任务失败时给出反馈
    onError: (err) =>
      toast({ title: err instanceof Error ? err.message : '操作失败', variant: 'destructive' }),
  });

  const rebuildIndexMutation = useMutation({
    mutationFn: () => aiApi.rebuildIndex(),
    onSuccess: (response) => {
      if (response.data.data?.task) setTask(response.data.data.task);
      fetchAllTaskStatus();
    },
    // 重建索引失败时给出反馈
    onError: (err) =>
      toast({ title: err instanceof Error ? err.message : '操作失败', variant: 'destructive' }),
  });

  const handleFeatureConfigChange = (feature: string, value: string) => {
    if (!featureConfig) return;
    const newConfig = { ...featureConfig, [feature]: value === '__default__' ? null : value };
    setFeatureConfig(newConfig);
    setIsSavingConfig(true);
    saveFeatureConfigMutation.mutate(newConfig, {
      onSettled: () => setIsSavingConfig(false),
    });
  };

  const activateMutation = useMutation({
    mutationFn: (modelId: string) => aiApi.config.activateModel(modelId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ai-models'] });
      queryClient.invalidateQueries({ queryKey: ['ai-config-status'] });
    },
    // 激活失败时给出反馈
    onError: (err) =>
      toast({ title: err instanceof Error ? err.message : '操作失败', variant: 'destructive' }),
  });

  const quickActivateMutation = useMutation({
    mutationFn: async (workersAiModel: AiWorkersAiCatalogModel) => {
      // 运行时只接入了对话/视觉/向量；生图、语音等模型可浏览但不能激活成对话模型
      const runtimeCapabilities = workersAiModel.capabilities.filter((capability) =>
        ['chat', 'vision', 'embedding'].includes(capability)
      );
      if (runtimeCapabilities.length === 0) {
        throw new Error('该模型类型尚未接入运行时，仅支持目录浏览');
      }
      const existingModel = models.find((m) => m.provider === 'workers_ai' && m.modelId === workersAiModel.id);
      if (existingModel) {
        await aiApi.config.activateModel(existingModel.id);
        return { action: 'activated', modelId: existingModel.id };
      } else {
        const createResult = await aiApi.config.createModel({
          name: workersAiModel.name || workersAiModel.id,
          provider: 'workers_ai',
          modelId: workersAiModel.id,
          isActive: true,
          capabilities: runtimeCapabilities,
        });
        return { action: 'created', modelId: createResult.data.data?.id };
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ai-models'] });
      queryClient.invalidateQueries({ queryKey: ['ai-config-status'] });
    },
    // 快速激活失败时给出反馈
    onError: (err) =>
      toast({ title: err instanceof Error ? err.message : '操作失败', variant: 'destructive' }),
  });

  useEffect(() => {
    fetchAllTaskStatus();
    fetchStats();
  }, []);

  const fetchAllTaskStatus = async () => {
    try {
      const [indexRes, summarizeRes, tagsRes] = await Promise.all([
        aiApi.getIndexStatus(),
        aiApi.getSummarizeTask(),
        aiApi.getTagsTask(),
      ]);
      if (indexRes.data.success && indexRes.data.data) setTask(indexRes.data.data);
      if (summarizeRes.data.success && summarizeRes.data.data) setSummarizeTask(summarizeRes.data.data);
      if (tagsRes.data.success && tagsRes.data.data) setTagsTask(tagsRes.data.data);
    } catch (error) {
      console.error('Failed to fetch task status:', error);
    }
  };

  useEffect(() => {
    const isAnyTaskRunning = [task, summarizeTask, tagsTask].some((t) => t && t.status === 'running');
    if (!isAnyTaskRunning) return;
    const interval = setInterval(() => {
      fetchAllTaskStatus();
      fetchStats();
    }, 10000);
    return () => clearInterval(interval);
  }, [task?.status, summarizeTask?.status, tagsTask?.status]);

  const fetchStats = async () => {
    try {
      const response = await aiApi.getIndexStats();
      if (response.data.success && response.data.data) setStats(response.data.data);
    } catch (error) {
      console.error('Failed to fetch stats:', error);
    }
  };

  const handleStartSummarize = async () => {
    setIsStartingSummarize(true);
    try {
      const response = await aiApi.summarizeBatch();
      const data = response.data.data;
      if (data) {
        // total=0 表示全部已有摘要，不要把空任务渲染成「已完成」
        if (data.task.total > 0) setSummarizeTask(data.task);
        else setSummarizeTask(null);
        toast({
          title: data.task.total > 0 ? '摘要任务已启动' : '没有需要生成摘要的文件',
          description: data.message,
        });
      }
    } catch (e: any) {
      console.error('Failed to start summarize:', e);
      // 启动摘要任务失败时给出反馈，避免只打印到控制台
      toast({
        title: '启动摘要任务失败',
        description: e instanceof Error ? e.message : '请稍后重试',
        variant: 'destructive',
      });
    } finally {
      setIsStartingSummarize(false);
    }
  };

  const handleRebuildSummaries = async () => {
    const ok = await confirmAction({
      title: '重建全部摘要？',
      description: '将为所有可抽取正文的文件重新生成摘要，已有摘要会被覆盖。',
      level: 'warn',
      confirmText: '开始重建',
    });
    if (!ok) return;

    setIsStartingSummarize(true);
    try {
      const response = await aiApi.rebuildSummaries();
      const data = response.data.data;
      if (data) {
        if (data.task.total > 0) setSummarizeTask(data.task);
        else setSummarizeTask(null);
        toast({
          title: data.task.total > 0 ? '摘要重建任务已启动' : '没有可重建摘要的文件',
          description: data.message,
        });
      }
    } catch (e: unknown) {
      console.error('Failed to rebuild summaries:', e);
      toast({
        title: '启动摘要重建失败',
        description: e instanceof Error ? e.message : '请稍后重试',
        variant: 'destructive',
      });
    } finally {
      setIsStartingSummarize(false);
    }
  };

  const handleStartTags = async () => {
    setIsStartingTags(true);
    try {
      const response = await aiApi.tagsBatch();
      const data = response.data.data;
      if (data) {
        if (data.task.total > 0) setTagsTask(data.task);
        else setTagsTask(null);
        toast({
          title: data.task.total > 0 ? '标签任务已启动' : '没有需要生成标签的图片',
          description: data.message,
        });
      }
    } catch (e: any) {
      console.error('Failed to start tags:', e);
      // 启动标签任务失败时给出反馈，避免只打印到控制台
      toast({
        title: '启动标签任务失败',
        description: e instanceof Error ? e.message : '请稍后重试',
        variant: 'destructive',
      });
    } finally {
      setIsStartingTags(false);
    }
  };

  const handleRebuildTags = async () => {
    const ok = await confirmAction({
      title: '重建全部图片标签？',
      description: '将重新为所有图片生成标签与描述，已有标签和描述会被覆盖。',
      level: 'warn',
      confirmText: '开始重建',
    });
    if (!ok) return;

    setIsStartingTags(true);
    try {
      const response = await aiApi.rebuildTags();
      const data = response.data.data;
      if (data) {
        if (data.task.total > 0) setTagsTask(data.task);
        else setTagsTask(null);
        toast({
          title: data.task.total > 0 ? '标签重建任务已启动' : '没有可重建标签的图片',
          description: data.message,
        });
      }
    } catch (e: unknown) {
      console.error('Failed to rebuild tags:', e);
      toast({
        title: '启动标签重建失败',
        description: e instanceof Error ? e.message : '请稍后重试',
        variant: 'destructive',
      });
    } finally {
      setIsStartingTags(false);
    }
  };

  const handleStartIndex = async () => {
    if (stats && (stats.editable.noSummary > 0 || stats.image.noTags > 0)) {
      setShowConfirmDialog(true);
      return;
    }
    executeStartIndex();
  };

  const executeStartIndex = async () => {
    setIsStarting(true);
    // 确认后关闭弹窗（原先重复调用两次，去重保留一次）
    setShowConfirmDialog(false);
    try {
      const response = await aiApi.indexAll();
      if (response.data.success && response.data.data) setTask(response.data.data.task);
    } catch (e: any) {
      console.error('Failed to start index:', e);
      // 启动索引任务失败时给出反馈，避免只打印到控制台
      toast({
        title: '启动索引任务失败',
        description: e instanceof Error ? e.message : '请稍后重试',
        variant: 'destructive',
      });
    } finally {
      setIsStarting(false);
    }
  };

  const handleCancelTask = async (type: 'index' | 'summarize' | 'tags') => {
    // 取消任务为 warn 级：已处理的部分会保留
    const ok = await confirmAction({
      title: '取消当前任务？',
      description: '已处理的部分会保留，未处理部分将停止。',
      level: 'warn',
      confirmText: '取消任务',
    });
    if (!ok) return;
    cancelTaskMutation.mutate(type);
  };

  const handleRebuildIndex = async () => {
    // 重建索引会清空全量索引并消耗配额，critical 级并要求输入「重建」
    const ok = await confirmAction({
      title: '重建全部索引？',
      description: '将清空现有全部索引并重新处理所有文件，可能消耗较多 AI 配额。',
      level: 'critical',
      confirmText: '开始重建',
      impact: '现有全部索引会被清空后重建，过程中将消耗较多 AI 配额与时间。',
      requireInput: '重建',
    });
    if (!ok) return;
    rebuildIndexMutation.mutate();
  };

  const handleDeleteProvider = async (connection: AiProviderConnection) => {
    // 删除供应商连接及可能的模型，属于危险操作，danger 级确认
    const ok = await confirmAction({
      title: `删除供应商「${connection.name}」？`,
      description: '该供应商的连接配置将被删除。',
      level: 'danger',
      confirmText: '删除',
    });
    if (!ok) return;

    let cascade = false;
    if (connection.modelCount > 0) {
      // 级联删除模型需再次 danger 级确认；取消则保留供应商不删除（沿用原逻辑）
      const cascadeOk = await confirmAction({
        title: `同时删除该供应商下的 ${connection.modelCount} 个模型？`,
        description: '这些模型配置将一并删除；若取消，本次不会删除供应商。',
        level: 'danger',
        confirmText: '同时删除',
      });
      if (!cascadeOk) {
        toast({ title: '未删除', description: '请先迁移或删除供应商下的模型', variant: 'destructive' });
        return;
      }
      cascade = true;
    }

    deleteProviderMutation.mutate({ providerId: connection.id, cascade });
  };

  const isAIAvailable = status?.configured;

  const tabs: { id: TabType; label: string; icon: typeof Cpu; badge?: number }[] = [
    { id: 'providers', label: '供应商', icon: Zap },
    { id: 'models', label: '模型', icon: Cpu, badge: models.length },
    { id: 'features', label: '功能模型', icon: Settings2 },
    { id: 'index', label: '索引与处理', icon: Database },
    { id: 'vectors', label: '向量库', icon: Layers },
    { id: 'memory', label: '记忆管理', icon: MessageSquare },
    { id: 'usage', label: '用量统计', icon: BarChart3 },
    // 系统配置为全局设置，仅管理员可见（后端同样做了管理员校验）
    ...(isAdmin ? [{ id: 'advanced' as TabType, label: '系统配置', icon: Sliders }] : []),
  ];

  return (
    <div className="space-y-6">
      <div className="-mx-4 lg:-mx-6 px-4 lg:px-6 py-4 sm:py-5 bg-gradient-to-r from-purple-50 via-white to-pink-50 dark:from-purple-950/30 dark:via-slate-900 dark:to-pink-950/30 border-b shadow-sm rounded-t-lg">
        <div>
          <div className="flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-6">
            <div className="flex items-center gap-3">
              <div className="p-2.5 sm:p-3 bg-gradient-to-br from-purple-500 to-pink-500 rounded-xl shadow-lg shadow-purple-500/25">
                <Cpu className="h-5 w-5 sm:h-6 sm:w-6 text-white" />
              </div>
              <div>
                <h1 className="text-xl sm:text-2xl lg:text-3xl font-bold">AI 配置中心</h1>
                <p className="text-xs sm:text-sm text-muted-foreground hidden sm:block">
                  供应商 · 模型管理 · 索引配置 · 系统配置
                </p>
              </div>
            </div>

            <div className="flex gap-2 ml-auto">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  fetchAllTaskStatus();
                  fetchStats();
                  queryClient.invalidateQueries({ queryKey: ['ai-models'] });
                  queryClient.invalidateQueries({ queryKey: ['ai-config-status'] });
                  queryClient.invalidateQueries({ queryKey: ['ai-feature-config'] });
                }}
                className="gap-2 text-xs sm:text-sm"
              >
                <RefreshCw className="h-4 w-4" />
                <span className="hidden sm:inline">刷新</span>
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => navigate('/ai-chat')}
                className="gap-2 text-xs sm:text-sm"
              >
                <MessageSquare className="h-4 w-4" />
                <span className="hidden sm:inline">AI 对话</span>
                <span className="sm:hidden">对话</span>
              </Button>
            </div>
          </div>

          {status && (
            <div className="mt-4 p-3 sm:p-4 bg-gradient-to-r from-purple-50 to-pink-50 dark:from-purple-950/30 dark:to-pink-950/30 rounded-lg border border-purple-200 dark:border-purple-800">
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
                <div className="flex items-center gap-2">
                  {status.configured ? (
                    <CheckCircle className="h-5 w-5 text-green-500 flex-shrink-0" />
                  ) : (
                    <AlertCircle className="h-5 w-5 text-yellow-500 flex-shrink-0" />
                  )}
                  <span className="font-medium text-sm sm:text-base">
                    {status.configured ? '✅ AI 已就绪' : '⚠️ AI 未配置'}
                  </span>
                </div>
                <div className="text-xs sm:text-sm text-muted-foreground">
                  已配置 {status.totalModels} 个模型 · 当前：{status.activeModel?.name || '默认 Workers AI'}
                </div>
              </div>
            </div>
          )}

          <div className="mt-4">
            <div className="flex gap-1 overflow-x-auto no-scrollbar pb-1">
              {tabs.map((tab) => {
                const Icon = tab.icon;
                return (
                  <button
                    key={tab.id}
                    onClick={() => handleTabChange(tab.id)}
                    className={`flex items-center gap-1.5 px-3 sm:px-4 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap flex-shrink-0 ${
                      activeTab === tab.id
                        ? 'bg-primary text-primary-foreground shadow-md'
                        : 'text-muted-foreground hover:text-foreground hover:bg-accent'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    <span>{tab.label}</span>
                    {tab.badge !== undefined && tab.badge > 0 && activeTab !== tab.id && (
                      <span
                        className={`px-1.5 py-0.5 rounded-full text-[10px] ${
                          activeTab === tab.id ? 'bg-primary-foreground/20' : 'bg-muted text-muted-foreground'
                        }`}
                      >
                        {tab.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      <div className="py-2">
        {activeTab === 'models' && (
          <div className="space-y-4">
            <ModelRankingCard canManage={isAdmin} />
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h2 className="text-lg sm:text-xl font-semibold">已配置的模型</h2>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  onClick={() => handleTabChange('providers')}
                  className="gap-2 flex-1 sm:flex-initial"
                >
                  <Sliders className="h-4 w-4" />
                  供应商连接
                </Button>
                <Button
                  variant="outline"
                  onClick={() => setProbeOpen(true)}
                  disabled={models.length === 0}
                  className="gap-2 flex-1 sm:flex-initial"
                >
                  <PlayCircle className="h-4 w-4" />
                  批量测试
                </Button>
                <Button onClick={() => setShowAddModal(true)} className="gap-2 flex-1 sm:flex-initial">
                  <Plus className="h-4 w-4" />
                  添加模型
                </Button>
              </div>
            </div>

            {modelsLoading ? (
              <div className="flex items-center justify-center py-12">
                <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
              </div>
            ) : models.length === 0 ? (
              <div className="text-center py-12 border-2 border-dashed rounded-lg">
                <Cpu className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
                <h3 className="text-base sm:text-lg font-medium mb-2">暂无配置的模型</h3>
                <p className="text-sm text-muted-foreground mb-4 max-w-md mx-auto">
                  先到「供应商」页连接一个供应商并拉取模型，或直接使用 Cloudflare Workers AI。
                </p>
                <div className="flex flex-col sm:flex-row gap-2 justify-center">
                  <Button onClick={() => handleTabChange('providers')} className="w-full sm:w-auto">
                    <Zap className="h-4 w-4 mr-2" />
                    连接供应商
                  </Button>
                  <Button variant="outline" onClick={() => setShowAddModal(true)} className="w-full sm:w-auto">
                    <Plus className="h-4 w-4 mr-2" />
                    添加 Workers AI 模型
                  </Button>
                </div>
              </div>
            ) : (
              <div className="space-y-8">
                {(() => {
                  // 按 providerId 分组：workers_ai 单独组，有 providerId 的归属对应提供商，其余归 ungrouped
                  const groups: Record<string, AiModel[]> = {};
                  models.forEach((model) => {
                    let key: string;
                    if (model.provider === 'workers_ai') {
                      key = 'workers_ai';
                    } else if (model.providerId) {
                      key = `provider_${model.providerId}`;
                    } else {
                      key = 'openai_compatible_ungrouped';
                    }
                    if (!groups[key]) groups[key] = [];
                    (groups[key] as AiModel[]).push(model);
                  });

                  const getGroupMeta = (key: string): { name: string; description?: string; isSystem?: boolean } => {
                    if (key === 'workers_ai')
                      return { name: 'Cloudflare Workers AI', description: '免费额度，零配置', isSystem: true };
                    if (key === 'openai_compatible_ungrouped')
                      return { name: '其他 OpenAI 兼容 API', description: '手动配置端点' };
                    const providerId = key.replace('provider_', '');
                    const found = providerConnections.find((p) => p.id === providerId);
                    return found
                      ? {
                          name: found.name,
                          description: found.description || found.apiEndpoint || undefined,
                          isSystem: false,
                        }
                      : { name: '未知供应商' };
                  };

                  const sortedKeys = Object.keys(groups).sort((a, b) => {
                    if (a === 'workers_ai') return -1;
                    if (b === 'workers_ai') return 1;
                    if (a === 'openai_compatible_ungrouped') return 1;
                    if (b === 'openai_compatible_ungrouped') return -1;
                    return getGroupMeta(a).name.localeCompare(getGroupMeta(b).name);
                  });

                  return sortedKeys.map((key) => {
                    const groupModels = (groups[key] as AiModel[]).sort(
                      (a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)
                    );
                    const meta = getGroupMeta(key);
                    const activeCount = groupModels.filter((m) => m.isActive).length;

                    return (
                      <div key={key}>
                        <div className="flex items-center gap-3 mb-3 pb-2 border-b">
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <h3 className="text-sm font-semibold">{meta.name}</h3>
                              {meta.isSystem && (
                                <span className="px-1.5 py-0.5 rounded text-[10px] bg-slate-100 dark:bg-slate-800 text-slate-500">
                                  系统
                                </span>
                              )}
                              {activeCount > 0 && (
                                <span className="px-1.5 py-0.5 rounded text-[10px] bg-primary/10 text-primary font-medium">
                                  {activeCount} 个激活
                                </span>
                              )}
                            </div>
                            {meta.description && (
                              <p className="text-xs text-muted-foreground mt-0.5 truncate">{meta.description}</p>
                            )}
                          </div>
                          <span className="text-xs text-muted-foreground flex-shrink-0">
                            {groupModels.length} 个模型
                          </span>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                          {groupModels.map((model) => (
                            <ModelCard
                              key={model.id}
                              model={model}
                              isExpanded={expandedModelId === model.id}
                              onToggleExpand={() => setExpandedModelId(expandedModelId === model.id ? null : model.id)}
                              onEdit={() => setEditingModel(model)}
                              onDelete={async () => {
                                // 删除模型配置为危险操作，danger 级确认
                                const ok = await confirmAction({
                                  title: '删除这个模型？',
                                  description: '模型配置将被删除，已生成的索引数据不受影响。',
                                  level: 'danger',
                                  confirmText: '删除',
                                });
                                if (!ok) return;
                                deleteMutation.mutate(model.id);
                              }}
                              onActivate={() => activateMutation.mutate(model.id)}
                              isActivating={activateMutation.isPending}
                              onTest={(modelId) => testModelMutation.mutate({ modelId })}
                              ranking={rankingByModel.get(model.id) ?? null}
                              testResult={testResult}
                              isTesting={
                                testModelMutation.isPending && testModelMutation.variables?.modelId === model.id
                              }
                            />
                          ))}
                        </div>
                      </div>
                    );
                  });
                })()}
              </div>
            )}
          </div>
        )}

        {activeTab === 'providers' && (
          <div className="space-y-4">
            {isAdmin && <CatalogSnapshotCard />}
            {showWorkersAiCatalog ? (
              <div className="space-y-4">
                <Button variant="outline" size="sm" onClick={() => setShowWorkersAiCatalog(false)}>
                  返回供应商
                </Button>
                <ProviderWorkersAiSection
                  models={models}
                  status={status ?? null}
                  quickActivateMutation={quickActivateMutation}
                />
              </div>
            ) : (
                <ProviderCatalogPanel
                  presets={providerPresets}
                  connections={providerConnections}
                  catalogProviders={catalogProviders ?? []}
                  workersAiModelCount={workersAiModels.length}
                  onConnect={(preset) => setProviderModal({ preset })}
                onManage={(connection) => setProviderModal({ connection })}
                onDelete={handleDeleteProvider}
                onOpenWorkersAi={() => setShowWorkersAiCatalog(true)}
              />
            )}
          </div>
        )}

        {activeTab === 'features' && (
          <FeatureModelsTab
            isAIAvailable={!!isAIAvailable}
            onSwitchToModels={() => setActiveTab('models')}
            featureConfig={featureConfig}
            models={models}
            providersData={providersData}
            configLoading={configLoading}
            isSavingConfig={isSavingConfig}
            onFeatureConfigChange={handleFeatureConfigChange}
            fallbackModelIds={fallbackModelIds}
          />
        )}

        {activeTab === 'index' && (
          <IndexProcessingTab
            isAIAvailable={!!isAIAvailable}
            onSwitchToModels={() => setActiveTab('models')}
            stats={stats}
            queueConfigured={status?.queueConfigured ?? true}
            task={task}
            summarizeTask={summarizeTask}
            tagsTask={tagsTask}
            isStartingSummarize={isStartingSummarize}
            isStartingTags={isStartingTags}
            onStartSummarize={handleStartSummarize}
            onRebuildSummaries={handleRebuildSummaries}
            onStartTags={handleStartTags}
            onRebuildTags={handleRebuildTags}
            onStartIndex={handleStartIndex}
            onRebuildIndex={handleRebuildIndex}
            onCancelIndex={() => handleCancelTask('index')}
            onCancelSummarize={() => handleCancelTask('summarize')}
            onCancelTags={() => handleCancelTask('tags')}
          />
        )}

        {activeTab === 'vectors' && (
          <VectorsTable
            vectorsData={vectorsData}
            isLoadingVectors={isLoadingVectors}
            vectorsError={vectorsError as Error | null}
            deletingVectorId={deletingVectorId}
            currentPage={vectorPage}
            totalPages={vectorsData?.pagination.totalPages || 1}
            totalRecords={vectorsData?.pagination.total || 0}
            formatFileSize={formatBytes}
            selectedIds={selectedVectorIds}
            isBatchDeleting={isVectorBatchDeleting}
            onToggleSelect={toggleVectorSelect}
            onToggleAll={toggleVectorSelectAll}
            onDeleteVector={handleDeleteVector}
            onDeleteSelected={handleDeleteSelectedVectors}
            onClearAll={handleClearAllVectors}
            onViewDetail={handleViewDetail}
            onRefresh={() => refetchVectors()}
            onPageChange={setVectorPage}
          />
        )}

        {activeTab === 'usage' && <UsageTab />}

        {activeTab === 'memory' && (
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h2 className="text-lg sm:text-xl font-semibold">AI 记忆管理</h2>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={memoryTypeFilter}
                  onChange={(e) => {
                    setMemoryTypeFilter(e.target.value);
                    setMemoryPage(1);
                  }}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                >
                  <option value="">全部类型</option>
                  <option value="operation">操作记录</option>
                  <option value="preference">用户偏好</option>
                  <option value="path">常用路径</option>
                  <option value="file_ref">文件引用</option>
                </select>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleDeleteSelectedMemories}
                  disabled={selectedMemoryIds.size === 0 || isMemoryBatchDeleting}
                  className="gap-2 text-destructive hover:text-destructive"
                >
                  {isMemoryBatchDeleting ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Trash2 className="h-4 w-4" />
                  )}
                  删除选中{selectedMemoryIds.size > 0 ? ` (${selectedMemoryIds.size})` : ''}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleClearAllMemories}
                  disabled={isMemoryBatchDeleting || (memoriesData?.total ?? 0) === 0}
                  className="gap-2 text-destructive hover:text-destructive"
                >
                  <Trash2 className="h-4 w-4" />
                  全部清空
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => queryClient.invalidateQueries({ queryKey: ['ai-memories'] })}
                  className="gap-2"
                >
                  <RefreshCw className="h-4 w-4" />
                  刷新
                </Button>
              </div>
            </div>

            {isLoadingMemories ? (
              <div className="flex items-center justify-center py-12">
                <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
              </div>
            ) : !memoriesData || memoriesData.items.length === 0 ? (
              <div className="text-center py-12 border-2 border-dashed rounded-lg">
                <MessageSquare className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
                <h3 className="text-base sm:text-lg font-medium mb-2">暂无记忆数据</h3>
                <p className="text-sm text-muted-foreground max-w-md mx-auto">
                  与 AI 对话后，系统会自动提取并保存有价值的记忆信息
                </p>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between mb-2">
                  <div className="text-sm text-muted-foreground">
                    共 {memoriesData.total} 条记忆
                    {selectedMemoryIds.size > 0 && (
                      <span className="ml-2 text-primary">已选 {selectedMemoryIds.size} 项</span>
                    )}
                  </div>
                  <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={memoriesData.items.every((item) => selectedMemoryIds.has(item.id))}
                      onChange={() => {
                        const allSelected = memoriesData.items.every((item) => selectedMemoryIds.has(item.id));
                        setSelectedMemoryIds((prev) => {
                          const next = new Set(prev);
                          for (const item of memoriesData.items) {
                            if (allSelected) next.delete(item.id);
                            else next.add(item.id);
                          }
                          return next;
                        });
                      }}
                      className="h-4 w-4 accent-primary"
                    />
                    全选本页
                  </label>
                </div>
                <div className="space-y-2">
                  {memoriesData.items.map((m) => (
                    <div
                      key={m.id}
                      className={`flex items-start gap-3 p-3 rounded-xl border bg-white dark:bg-slate-800/50 transition-colors group ${
                        selectedMemoryIds.has(m.id)
                          ? 'border-primary/60 bg-primary/[0.03] dark:bg-primary/[0.06]'
                          : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={selectedMemoryIds.has(m.id)}
                        onChange={() => toggleMemorySelect(m.id)}
                        className="mt-1 h-4 w-4 flex-shrink-0 accent-primary"
                        aria-label="选择记忆"
                      />
                      <span
                        className={`flex-shrink-0 px-2 py-0.5 rounded-full text-[10px] font-medium ${
                          m.type === 'operation'
                            ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300'
                            : m.type === 'preference'
                              ? 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300'
                              : m.type === 'path'
                                ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300'
                                : 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300'
                        }`}
                      >
                        {m.type === 'operation'
                          ? '操作'
                          : m.type === 'preference'
                            ? '偏好'
                            : m.type === 'path'
                              ? '路径'
                              : '引用'}
                      </span>
                      <p className="flex-1 text-sm text-slate-700 dark:text-slate-300 leading-relaxed">{m.summary}</p>
                      <span className="flex-shrink-0 text-[11px] text-slate-400 whitespace-nowrap">
                        {new Date(m.createdAt).toLocaleDateString()}
                      </span>
                      <button
                        onClick={async () => {
                          // 删除单条记忆为危险操作，danger 级确认
                          const ok = await confirmAction({
                            title: '删除这条记忆？',
                            description: '该记忆将被永久删除，操作不可恢复。',
                            level: 'danger',
                            confirmText: '删除',
                          });
                          if (!ok) return;
                          setDeletingMemoryId(m.id);
                          deleteMemoryMutation.mutate(m.id);
                        }}
                        disabled={deletingMemoryId === m.id && deleteMemoryMutation.isPending}
                        className="flex-shrink-0 p-1 rounded opacity-0 group-hover:opacity-100 hover:bg-red-50 dark:hover:bg-red-900/20 text-slate-400 hover:text-red-500 transition-all touch-visible"
                        title="删除记忆"
                      >
                        {deletingMemoryId === m.id && deleteMemoryMutation.isPending ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <X className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  ))}
                </div>
                {memoriesData.total > 20 && (
                  <div className="flex items-center justify-center gap-2 pt-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={memoryPage <= 1}
                      onClick={() => setMemoryPage((p) => Math.max(1, p - 1))}
                    >
                      上一页
                    </Button>
                    <span className="text-sm text-muted-foreground">
                      {memoryPage} / {Math.ceil(memoriesData.total / 20)}
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={memoryPage >= Math.ceil(memoriesData.total / 20)}
                      onClick={() => setMemoryPage((p) => p + 1)}
                    >
                      下一页
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {activeTab === 'advanced' && isAdmin && (
          <SystemConfigPanel
            systemConfigs={systemConfigs}
            configLoading={configLoading}
            models={models}
            visionModels={visionModels}
            workersAiModels={workersAiModels}
            modelCapabilityMap={modelCapabilityMap}
            onRefetch={() => refetchSystemConfig()}
            onUpdate={(params) => updateSystemConfigMutation.mutate(params)}
            onReset={(key) => resetSystemConfigMutation.mutate(key)}
            isUpdatePending={updateSystemConfigMutation.isPending}
            isResetPending={resetSystemConfigMutation.isPending}
          />
        )}
      </div>

      {(showAddModal || editingModel) && (
        <ModelFormModal
          model={editingModel}
          connections={providerConnections}
          workersAiModels={workersAiModels}
          onClose={() => {
            setShowAddModal(false);
            setEditingModel(null);
          }}
          onSubmit={(data) => {
            if (editingModel) {
              updateMutation.mutate({ modelId: editingModel.id, data });
            } else {
              createMutation.mutate(data);
            }
          }}
          isLoading={createMutation.isPending || updateMutation.isPending}
        />
      )}

      <ModelProbeDialog open={probeOpen} onClose={() => setProbeOpen(false)} models={models} />

      {showConfirmDialog && (
        <AppDialog
          open
          onClose={() => setShowConfirmDialog(false)}
          stackId="ai-settings-full-index-confirm"
          title="确认生成全量索引"
          widthClass="max-w-lg"
          footer={
            <>
              <Button variant="outline" onClick={() => setShowConfirmDialog(false)} className="w-full sm:w-auto">
                取消
              </Button>
              <Button onClick={executeStartIndex} disabled={isStarting} className="w-full sm:w-auto">
                {isStarting && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
                确认开始
              </Button>
            </>
          }
        >
          <div className="space-y-3 text-sm">
            <p>此操作将为所有未建立索引的文件生成向量索引，用于语义搜索功能。</p>
            <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-lg p-4 space-y-2">
              <p className="font-medium text-amber-800 dark:text-amber-200">⚠️ 重要提示：</p>
              <ul className="text-amber-700 dark:text-amber-300 space-y-1 list-disc list-inside">
                <li>此操作将处理您的所有文件数据</li>
                <li>任务将在后台异步执行，可能需要较长时间</li>
                <li>大量文件可能消耗 AI API 配额</li>
                <li>索引期间可随时查看进度</li>
              </ul>
            </div>
            <p className="text-muted-foreground">确认后，系统将在后台自动处理所有文件。</p>
          </div>
        </AppDialog>
      )}

      {providerModal && (
        <ProviderConnectionModal
          preset={providerModal.preset ?? null}
          connection={providerModal.connection ?? null}
          onClose={() => setProviderModal(null)}
          onSaved={invalidateProviderData}
        />
      )}

      {/* 向量索引详情弹窗 */}
      {showDetailModal && sampleData && (
        <AppDialog
          open
          onClose={() => setShowDetailModal(false)}
          title="向量索引详情"
          description="查看文件的向量化详细信息"
          widthClass="max-w-2xl"
        >
          <div className="space-y-4">
                {/* 文件基本信息卡片 */}
                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="text-base flex items-center gap-2">
                      <FileText className="h-4 w-4" />
                      文件信息
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">文件名:</span>
                        <span className="font-medium truncate ml-2 max-w-[200px]" title={sampleData.file?.name}>
                          {sampleData.file?.name || '-'}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">文件类型:</span>
                        <span className="font-mono text-xs bg-muted px-1.5 py-0.5 rounded">
                          {sampleData.file?.mimeType || '-'}
                        </span>
                      </div>
                      <div className="flex justify-between items-center">
                        <span className="text-muted-foreground">索引状态:</span>
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium ${
                            sampleData.file?.vectorIndexedAt
                              ? 'bg-green-100 text-green-700 dark:bg-green-800 dark:text-green-300'
                              : 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300'
                          }`}
                        >
                          {sampleData.file?.vectorIndexedAt ? (
                            <>
                              <CheckCircle className="h-3 w-3" />
                              已索引
                            </>
                          ) : (
                            <>
                              <XCircle className="h-3 w-3" />
                              未索引
                            </>
                          )}
                        </span>
                      </div>
                    </div>
                  </CardContent>
                </Card>

                {/* 索引状态卡片 */}
                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="text-base flex items-center gap-2">
                      <Sparkles className="h-4 w-4" />
                      索引状态
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    {sampleData.file?.vectorIndexedAt ? (
                      <div className="space-y-2 text-sm">
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">索引时间:</span>
                          <span>
                            {sampleData.file?.vectorIndexedAt
                              ? new Date(sampleData.file.vectorIndexedAt).toLocaleString('zh-CN', {
                                  year: 'numeric',
                                  month: '2-digit',
                                  day: '2-digit',
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })
                              : '-'}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-muted-foreground" title="索引详情只返回前几个分块的预览">
                            预览文本长度:
                          </span>
                          <span>{sampleData.indexedText?.length?.toLocaleString() || 0} 字符</span>
                        </div>
                        {sampleData.vectorize?.metadata && (
                          <div className="flex justify-between">
                            <span className="text-muted-foreground">向量元数据:</span>
                            <span
                              className="font-mono text-xs bg-muted px-1.5 py-0.5 rounded max-w-[200px] truncate"
                              title={JSON.stringify(sampleData.vectorize.metadata)}
                            >
                              {Object.keys(sampleData.vectorize.metadata).join(', ') || '-'}
                            </span>
                          </div>
                        )}
                        {sampleData.file?.aiSummaryAt &&
                          new Date(sampleData.file.aiSummaryAt) > new Date(sampleData.file.vectorIndexedAt) && (
                            <p className="text-xs text-amber-600 dark:text-amber-400">
                              AI 摘要晚于索引时间，当前预览是旧索引快照；点击下方「重新索引」同步最新内容。
                            </p>
                          )}
                      </div>
                    ) : (
                      <p className="text-sm text-muted-foreground italic">该文件尚未建立向量索引</p>
                    )}
                  </CardContent>
                </Card>

                {/* 索引文本预览卡片 */}
                {sampleData.indexedText && (
                  <Card>
                    <CardHeader className="pb-3">
                      <CardTitle className="text-base flex items-center gap-2">
                        <FileText className="h-4 w-4" />
                        索引文本预览
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      <div className="bg-muted/50 rounded-lg p-4 max-h-[300px] overflow-y-auto border">
                        <pre className="text-xs whitespace-pre-wrap font-mono leading-relaxed">
                          {sampleData.indexedText.length > 1000
                            ? `${sampleData.indexedText.substring(0, 1000)}...`
                            : sampleData.indexedText}
                        </pre>
                      </div>
                      {sampleData.indexedText.length > 1000 && (
                        <p className="text-xs text-muted-foreground mt-2 text-center">
                          已截断显示，完整内容共 {sampleData.indexedText.length.toLocaleString()} 字符
                        </p>
                      )}
                    </CardContent>
                  </Card>
                )}

                {/* 元数据JSON卡片 */}
                {sampleData.vectorize?.metadata && Object.keys(sampleData.vectorize.metadata).length > 0 && (
                  <Card>
                    <CardHeader className="pb-3">
                      <details className="cursor-pointer group">
                        <summary className="flex items-center gap-2 list-none">
                          <Layers className="h-4 w-4" />
                          <CardTitle className="text-base inline-flex items-center gap-2 group-hover:text-primary transition-colors">
                            元数据 (JSON)
                            <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" />
                          </CardTitle>
                        </summary>
                      </details>
                    </CardHeader>
                    <CardContent>
                      <pre className="bg-muted rounded-lg p-4 text-xs overflow-x-auto font-mono border">
                        {JSON.stringify(sampleData.vectorize.metadata, null, 2)}
                      </pre>
                    </CardContent>
                  </Card>
                )}

                <div className="flex justify-end">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handleReindexDetail}
                    disabled={isReindexing || !sampleData.file?.id}
                  >
                    <RefreshCw className={`h-3.5 w-3.5 mr-1 ${isReindexing ? 'animate-spin' : ''}`} />
                    {isReindexing ? '提交中...' : '重新索引'}
                  </Button>
                </div>
              </div>
        </AppDialog>
      )}
    </div>
  );
}
