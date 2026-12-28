/**
 * index.ts
 * 共享类型定义
 *
 * 功能:
 * - 用户类型定义
 * - 文件类型定义
 * - API响应类型
 * - 常量定义
 *
 * 前后端共用，确保类型一致性
 */

export interface User {
  id: string;
  email: string;
  name: string | null;
  role: UserRole;
  storageQuota: number | null;
  storageUsed: number;
  emailVerified: boolean;
  createdAt: string;
  updatedAt: string;
}

export type UserRole = 'admin' | 'user';

export interface FileItem {
  id: string;
  userId: string;
  parentId: string | null;
  name: string;
  path: string;
  type: FileType;
  size: number;
  r2Key: string;
  mimeType: string | null;
  hash: string | null;
  isFolder: boolean;
  allowedMimeTypes?: string | null;
  bucketId: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  tags?: FileTag[];
  permissions?: FilePermission[];
  // AI fields
  aiSummary?: string | null;
  aiSummaryAt?: string | null;
  aiTags?: string | null; // JSON array string
  aiTagsAt?: string | null;
  vectorIndexedAt?: string | null;
  isStarred?: boolean;
  /** 当前用户对该文件的有效权限（列表/详情接口返回） */
  accessPermission?: PermissionLevel | null;
  /** 当前用户是否可写入该文件/目录（详情接口返回） */
  canWrite?: boolean;
  isOwner?: boolean;
}

export interface UploadedFile {
  id: string;
  name: string;
  size: number;
  mimeType: string | null;
  path: string;
  bucketId: string | null;
  createdAt: string;
  /** 命中去重（秒传）：服务端已存在相同哈希文件，本次未重复占用存储 */
  deduped?: boolean;
}

export type FileType = 'file' | 'folder';

export interface FileTag {
  id: string;
  /** null = 未挂到任何文件的标签定义（标签库里待选的标签） */
  fileId: string | null;
  userId: string;
  name: string;
  color: string;
  createdAt: string;
}

export interface FilePermission {
  id: string;
  fileId: string;
  userId: string | null;
  permission: PermissionLevel;
  grantedBy: string;
  /** user | group | team | public */
  subjectType: string;
  groupId: string | null;
  teamId: string | null;
  expiresAt: string | null;
  inheritToChildren: boolean;
  scope: string;
  sourcePermissionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export type PermissionLevel = 'read' | 'write' | 'admin';

export interface Share {
  id: string;
  fileId: string;
  userId: string;
  password: string | null;
  expiresAt: string | null;
  downloadLimit: number | null;
  downloadCount: number;
  createdAt: string;
}

export interface AuditLog {
  id: string;
  userId: string | null;
  userName?: string | null;
  userEmail?: string | null;
  action: AuditAction;
  resourceType: string;
  resourceId: string | null;
  details: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  status: 'success' | 'failed';
  errorMessage: string | null;
  createdAt: string;
}

export type AuditAction =
  | 'user.login'
  | 'user.logout'
  | 'user.register'
  | 'user.update'
  | 'user.delete'
  | 'file.upload'
  | 'file.download'
  | 'file.delete'
  | 'file.move'
  | 'file.rename'
  | 'file.update'
  | 'folder.create'
  | 'share.create'
  | 'share.access'
  | 'share.delete'
  | 'bucket.create'
  | 'bucket.update'
  | 'bucket.delete'
  | 'permission.grant'
  | 'permission.revoke'
  | 'permission.update'
  | 'permission.delete'
  | 'group.create'
  | 'group.update'
  | 'group.delete'
  | 'group.member.add'
  | 'group.member.remove'
  | 'group.member.role_change'
  | 'apikey.create'
  | 'apikey.update'
  | 'apikey.delete'
  | 'webhook.create'
  | 'webhook.update'
  | 'webhook.delete'
  | 'admin.user_update'
  | 'admin.config_change'
  | 'admin.invite_code_create'
  | 'admin.email_config_update'
  | 'admin.email_test'
  | 'admin.email_broadcast'
  | 'admin.invite_code_revoke'
  | 'admin.storage_audit'
  | 'admin.storage_audit_force'
  | 'admin.storage_cleanup_orphans'
  | 'admin.storage_mark_missing_deleted'
  | 'socle.package_install'
  | 'socle.package_update'
  | 'socle.package_uninstall'
  | 'socle.package_sync';

export interface UserDevice {
  id: string;
  userId: string;
  deviceId: string;
  deviceName: string | null;
  deviceType: 'desktop' | 'mobile' | 'tablet' | 'unknown';
  ipAddress: string | null;
  userAgent: string | null;
  lastActive: string;
  createdAt: string;
}

export interface UploadTask {
  id: string;
  userId: string;
  fileName: string;
  fileSize: number;
  mimeType: string | null;
  parentId: string | null;
  bucketId: string | null;
  teamId: string | null;
  r2Key: string;
  uploadId: string;
  totalParts: number;
  uploadedParts: number[];
  status: UploadTaskStatus;
  progress: number;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

export type UploadTaskStatus = 'pending' | 'uploading' | 'paused' | 'completed' | 'failed' | 'expired' | 'aborted';

export interface DownloadTask {
  id: string;
  userId: string;
  url: string;
  fileName: string | null;
  fileSize: number | null;
  parentId: string | null;
  bucketId: string | null;
  status: DownloadTaskStatus;
  progress: number;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export type DownloadTaskStatus = 'pending' | 'downloading' | 'paused' | 'completed' | 'failed';

export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: ApiError;
}

export interface ApiError {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface PaginationParams {
  page: number;
  limit: number;
}

export interface FileListParams extends PaginationParams {
  parentId: string | null;
  sortBy?: 'name' | 'size' | 'createdAt' | 'updatedAt' | 'mimeType';
  sortOrder?: 'asc' | 'desc';
  search?: string;
  tags?: string[];
  mimeType?: string;
  minSize?: number;
  maxSize?: number;
  createdAfter?: string;
  createdBefore?: string;
  starred?: boolean | string;
  /** 仅返回文件夹（true）或仅返回文件（false），不传则不限制 */
  isFolder?: boolean | string;
  /** scope='all': 搜索用户全部文件（不限目录层级） */
  scope?: 'all';
}

export interface ShareCreateParams {
  fileId: string;
  password?: string;
  expiresAt?: string;
  downloadLimit?: number;
}

export interface AuthLoginParams {
  email: string;
  password: string;
  deviceId?: string;
  deviceName?: string;
}

export interface AuthRegisterParams extends AuthLoginParams {
  name?: string;
  inviteCode?: string;
}

export interface AuthResponse {
  user: User;
  token: string;
  deviceId?: string;
}

/** 已启用 TOTP 时，登录先返回临时凭证，需再调用 /api/auth/2fa/verify */
export interface TwoFactorChallenge {
  requires2FA: true;
  tempToken: string;
}

export interface BatchOperationResult {
  success: number;
  failed: number;
  errors: Array<{ id: string; error: string }>;
}

export interface FileSearchResult {
  items: FileItem[];
  total: number;
  aggregations?: {
    types: Record<string, number>;
    mimeTypes: Record<string, number>;
    tags: Record<string, number>;
    sizeRange: { min: number; max: number };
  };
}
