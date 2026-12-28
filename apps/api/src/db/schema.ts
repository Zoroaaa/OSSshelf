/**
 * schema.ts
 * 数据库表结构定义
 *
 * 功能:
 * - 定义所有数据库表结构
 * - 定义表索引和约束
 * - 使用Drizzle ORM的SQLite适配器
 *
 * 注意：SQL 迁移文件（apps/api/migrations/*.sql）是表结构的唯一事实源。
 * 本文件仅用于类型推导与查询构建，禁止用 drizzle-kit generate 覆盖迁移，
 * 新增字段/索引时必须同时提交对应的迁移文件。
 */

import { sqliteTable, text, integer, real, uniqueIndex, index, primaryKey } from 'drizzle-orm/sqlite-core';

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull().unique(),
    passwordHash: text('password_hash').notNull(),
    name: text('name'),
    role: text('role').default('user').notNull(),
    storageQuota: integer('storage_quota').default(10737418240),
    storageUsed: integer('storage_used').default(0).notNull(),
    emailVerified: integer('email_verified', { mode: 'boolean' }).notNull().default(false),
    emailPreferences: text('email_preferences').notNull().default('{}'),
    passwordChangedAt: text('password_changed_at'),
    totpSecret: text('totp_secret'),
    totpEnabled: integer('totp_enabled', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => ({
    roleIdx: index('idx_users_role').on(table.role),
    createdIdx: index('idx_users_created').on(table.createdAt),
  })
);

// 文件评论/批注：parent_id 只支持一层回复；resolved_at 非空表示已解决。
export const fileComments = sqliteTable(
  'file_comments',
  {
    id: text('id').primaryKey(),
    fileId: text('file_id')
      .notNull()
      .references(() => files.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    parentId: text('parent_id'),
    body: text('body').notNull(),
    anchor: text('anchor'),
    resolvedAt: text('resolved_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => ({
    fileIdx: index('idx_file_comments_file').on(table.fileId, table.createdAt),
    parentIdx: index('idx_file_comments_parent').on(table.parentId),
  })
);

// 恢复码只存 sha256 哈希；明文仅在启用 2FA 时一次性返回。
export const totpRecoveryCodes = sqliteTable(
  'totp_recovery_codes',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    usedAt: text('used_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    userIdx: index('idx_totp_recovery_user').on(table.userId),
  })
);

export const files = sqliteTable(
  'files',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    parentId: text('parent_id'),
    name: text('name').notNull(),
    path: text('path').notNull(),
    type: text('type'),
    size: integer('size').default(0).notNull(),
    r2Key: text('r2_key').notNull(),
    mimeType: text('mime_type'),
    hash: text('hash'),
    isFolder: integer('is_folder', { mode: 'boolean' }).default(false).notNull(),
    allowedMimeTypes: text('allowed_mime_types'),
    refCount: integer('ref_count').default(1).notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    deletedAt: text('deleted_at'),
    teamId: text('team_id'), // 可空：属于哪个团队的共享空间
    accessLevel: text('access_level'), // 文件夹访问级别: private | team | public_read | public_write
    bucketId: text('bucket_id'),
    directLinkToken: text('direct_link_token').unique(),
    directLinkExpiresAt: text('direct_link_expires_at'),
    currentVersion: integer('current_version').default(1),
    maxVersions: integer('max_versions').default(10),
    versionRetentionDays: integer('version_retention_days').default(30),
    description: text('description'),
    noteCount: integer('note_count').default(0),
    aiSummary: text('ai_summary'),
    aiSummaryAt: text('ai_summary_at'),
    // N-5：OCR / 音视频转写文本，buildFileTextForVector 会拼进检索文本
    ocrText: text('ocr_text'),
    transcriptText: text('transcript_text'),
    /** PDF/DOCX/PPTX/XLSX 抽取的正文；extractVersion 用于模型/抽取器升级后重跑 */
    documentText: text('document_text'),
    extractVersion: text('extract_version'),
    aiTags: text('ai_tags'),
    aiTagsAt: text('ai_tags_at'),
    vectorIndexedAt: text('vector_indexed_at'),
    isStarred: integer('is_starred', { mode: 'boolean' }).default(false),
  },
  (table) => ({
    userParentIdx: index('idx_files_user_parent_active').on(table.userId, table.parentId),
    userDeletedIdx: index('idx_files_user_deleted').on(table.userId, table.deletedAt),
    userTypeIdx: index('idx_files_user_type').on(table.userId, table.type),
    userMimeIdx: index('idx_files_user_mime').on(table.userId, table.mimeType),
    userCreatedIdx: index('idx_files_user_created').on(table.userId, table.createdAt),
    userUpdatedIdx: index('idx_files_user_updated').on(table.userId, table.updatedAt),
    userSizeIdx: index('idx_files_user_size').on(table.userId, table.size),
    hashIdx: index('idx_files_hash').on(table.hash),
    hashBucketIdx: index('idx_files_hash_bucket').on(table.hash, table.bucketId),
    directLinkTokenIdx: index('idx_files_direct_link_token').on(table.directLinkToken),
    vectorIndexedIdx: index('idx_files_vector_indexed').on(table.userId, table.vectorIndexedAt),
    aiSummaryIdx: index('idx_files_ai_summary').on(table.userId, table.aiSummaryAt),
    aiTagsIdx: index('idx_files_ai_tags').on(table.userId, table.aiTagsAt),
    isStarredIdx: index('idx_files_is_starred').on(table.userId, table.isStarred, table.updatedAt),
    teamIdx: index('idx_files_team').on(table.teamId),
  })
);

export const shares = sqliteTable(
  'shares',
  {
    id: text('id').primaryKey(),
    fileId: text('file_id')
      .notNull()
      .references(() => files.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    password: text('password'),
    expiresAt: text('expires_at'),
    downloadLimit: integer('download_limit'),
    downloadCount: integer('download_count').default(0).notNull(),
    isUploadLink: integer('is_upload_link', { mode: 'boolean' }).default(false).notNull(),
    uploadToken: text('upload_token').unique(),
    maxUploadSize: integer('max_upload_size'),
    uploadAllowedMimeTypes: text('upload_allowed_mime_types'),
    maxUploadCount: integer('max_upload_count'),
    uploadCount: integer('upload_count').default(0).notNull(),
    viewCount: integer('view_count').default(0).notNull(),
    lastAccessedAt: text('last_accessed_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    expiresIdx: index('idx_shares_expires').on(table.expiresAt),
    userCreatedIdx: index('idx_shares_user_created').on(table.userId, table.createdAt),
    fileActiveIdx: index('idx_shares_file_active').on(table.fileId, table.expiresAt),
    uploadTokenIdx: index('idx_shares_upload_token').on(table.uploadToken),
    uploadLinkIdx: index('idx_shares_upload_link').on(table.userId, table.isUploadLink),
  })
);

// 分享访问明细：仅记录浏览/下载/上传动作，用于所有者查看 7 日趋势与最近访问。
export const shareAccessLogs = sqliteTable(
  'share_access_logs',
  {
    id: text('id').primaryKey(),
    shareId: text('share_id')
      .notNull()
      .references(() => shares.id, { onDelete: 'cascade' }),
    action: text('action').notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    shareIdx: index('idx_share_access_logs_share').on(table.shareId, table.createdAt),
    createdIdx: index('idx_share_access_logs_created').on(table.createdAt),
  })
);

export const storageBuckets = sqliteTable(
  'storage_buckets',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    provider: text('provider').notNull(),
    bucketName: text('bucket_name').notNull(),
    endpoint: text('endpoint'),
    region: text('region'),
    accessKeyId: text('access_key_id').notNull(),
    secretAccessKey: text('secret_access_key').notNull(),
    pathStyle: integer('path_style', { mode: 'boolean' }).default(false).notNull(),
    isDefault: integer('is_default', { mode: 'boolean' }).default(false).notNull(),
    isActive: integer('is_active', { mode: 'boolean' }).default(true).notNull(),
    storageUsed: integer('storage_used').default(0).notNull(),
    fileCount: integer('file_count').default(0).notNull(),
    storageQuota: integer('storage_quota'),
    notes: text('notes'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => ({
    userActiveIdx: index('idx_buckets_user_active').on(table.userId, table.isActive),
    providerIdx: index('idx_buckets_provider').on(table.provider),
    // 注意：每用户只允许一个默认桶由业务层保证（设置新默认桶前先清除旧默认），
    // 此处用普通索引以允许用户拥有多个存储桶记录
    userDefaultIdx: index('idx_storage_buckets_user_default').on(table.userId, table.isDefault),
  })
);

export const storageDeletionQueue = sqliteTable(
  'storage_deletion_queue',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    bucketId: text('bucket_id'),
    objectKey: text('object_key').notNull(),
    reason: text('reason'),
    attempts: integer('attempts').default(0).notNull(),
    lastError: text('last_error'),
    nextRetryAt: text('next_retry_at').notNull(),
    createdAt: text('created_at').notNull(),
    resolvedAt: text('resolved_at'),
  },
  (table) => ({
    dueIdx: index('idx_storage_deletion_due').on(table.resolvedAt, table.nextRetryAt),
    objectIdx: index('idx_storage_deletion_object').on(table.objectKey),
  })
);

export const fileTags = sqliteTable(
  'file_tags',
  {
    id: text('id').primaryKey(),
    // NULL = 标签定义行（还没挂到任何文件上）；非空才是文件关联行。
    // 定义行不能用 '' 之类的伪 fileId 占位：D1 默认开启外键校验，'' 会直接违反 files 外键。
    fileId: text('file_id').references(() => files.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    color: text('color').default('#6366f1'),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    fileIdx: index('idx_file_tags_file').on(table.fileId),
    userNameIdx: index('idx_file_tags_user_name').on(table.userId, table.name),
    uniqueIdx: uniqueIndex('idx_file_tags_unique').on(table.fileId, table.name),
  })
);

export const userGroups = sqliteTable(
  'user_groups',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => ({
    ownerIdx: index('idx_user_groups_owner').on(table.ownerId),
  })
);

export const groupMembers = sqliteTable(
  'group_members',
  {
    id: text('id').primaryKey(),
    groupId: text('group_id')
      .notNull()
      .references(() => userGroups.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull().default('member'),
    addedBy: text('added_by').references(() => users.id),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    userIdx: index('idx_group_members_user').on(table.userId),
    groupIdx: index('idx_group_members_group').on(table.groupId),
    uniqueIdx: uniqueIndex('idx_group_members_unique').on(table.groupId, table.userId),
  })
);

export const filePermissions = sqliteTable(
  'file_permissions',
  {
    id: text('id').primaryKey(),
    fileId: text('file_id')
      .notNull()
      .references(() => files.id, { onDelete: 'cascade' }),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    permission: text('permission').notNull().default('read'),
    grantedBy: text('granted_by')
      .notNull()
      .references(() => users.id),
    subjectType: text('subject_type').notNull().default('user'),
    groupId: text('group_id').references(() => userGroups.id, { onDelete: 'cascade' }),
    teamId: text('team_id').references(() => teams.id, { onDelete: 'cascade' }),
    expiresAt: text('expires_at'),
    inheritToChildren: integer('inherit_to_children', { mode: 'boolean' }).notNull().default(true),
    scope: text('scope').notNull().default('explicit'),
    sourcePermissionId: text('source_permission_id'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => ({
    fileIdx: index('idx_file_permissions_file').on(table.fileId),
    userIdx: index('idx_file_permissions_user').on(table.userId),
    groupIdx: index('idx_file_permissions_group').on(table.groupId),
    teamIdx: index('idx_file_permissions_team').on(table.teamId),
    expiresIdx: index('idx_file_permissions_expires').on(table.expiresAt),
    scopeIdx: index('idx_file_permissions_scope').on(table.scope),
    uniqueUserIdx: uniqueIndex('idx_file_permissions_unique_user').on(table.fileId, table.userId),
    uniqueGroupIdx: uniqueIndex('idx_file_permissions_unique_group').on(table.fileId, table.groupId),
  })
);

export const auditLogs = sqliteTable(
  'audit_logs',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id'),
    details: text('details'),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    status: text('status').default('success'),
    errorMessage: text('error_message'),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    userIdx: index('idx_audit_logs_user').on(table.userId, table.createdAt),
    actionIdx: index('idx_audit_logs_action').on(table.action, table.createdAt),
    resourceIdx: index('idx_audit_logs_resource').on(table.resourceType, table.resourceId),
    createdIdx: index('idx_audit_logs_created').on(table.createdAt),
  })
);

export const loginAttempts = sqliteTable(
  'login_attempts',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull(),
    ipAddress: text('ip_address').notNull(),
    success: integer('success', { mode: 'boolean' }).notNull().default(false),
    userAgent: text('user_agent'),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    emailIdx: index('idx_login_attempts_email').on(table.email, table.createdAt),
    ipIdx: index('idx_login_attempts_ip').on(table.ipAddress, table.createdAt),
  })
);

export const userDevices = sqliteTable(
  'user_devices',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    deviceId: text('device_id').notNull(),
    deviceName: text('device_name'),
    deviceType: text('device_type'),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    lastActive: text('last_active').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    userIdx: index('idx_user_devices_user').on(table.userId),
    uniqueIdx: uniqueIndex('idx_user_devices_unique').on(table.userId, table.deviceId),
  })
);

export const uploadTasks = sqliteTable(
  'upload_tasks',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    fileName: text('file_name').notNull(),
    fileSize: integer('file_size').notNull(),
    mimeType: text('mime_type'),
    parentId: text('parent_id'),
    bucketId: text('bucket_id'),
    teamId: text('team_id'),
    r2Key: text('r2_key').notNull(),
    uploadId: text('upload_id').notNull(),
    totalParts: integer('total_parts').notNull(),
    uploadedParts: text('uploaded_parts').default('[]'),
    status: text('status').default('pending'),
    progress: integer('progress').default(0),
    errorMessage: text('error_message'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    expiresAt: text('expires_at').notNull(),
  },
  (table) => ({
    userIdx: index('idx_upload_tasks_user').on(table.userId, table.status),
    expiresIdx: index('idx_upload_tasks_expires').on(table.expiresAt),
  })
);

export const downloadTasks = sqliteTable(
  'download_tasks',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    url: text('url').notNull(),
    fileName: text('file_name'),
    fileSize: integer('file_size'),
    parentId: text('parent_id'),
    bucketId: text('bucket_id'),
    status: text('status').default('pending'),
    progress: integer('progress').default(0),
    errorMessage: text('error_message'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    completedAt: text('completed_at'),
  },
  (table) => ({
    userIdx: index('idx_download_tasks_user').on(table.userId, table.status),
    statusIdx: index('idx_download_tasks_status').on(table.status, table.createdAt),
  })
);

export const telegramFileRefs = sqliteTable(
  'telegram_file_refs',
  {
    id: text('id').primaryKey(),
    fileId: text('file_id').notNull(),
    r2Key: text('r2_key').notNull().unique(),
    tgFileId: text('tg_file_id').notNull(),
    tgFileSize: integer('tg_file_size'),
    bucketId: text('bucket_id').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    r2KeyIdx: index('idx_tg_refs_r2key').on(table.r2Key),
    fileIdIdx: index('idx_tg_refs_file_id').on(table.fileId),
    bucketIdx: index('idx_tg_refs_bucket').on(table.bucketId),
  })
);

export const telegramFileChunks = sqliteTable(
  'telegram_file_chunks',
  {
    id: text('id').primaryKey(),
    groupId: text('group_id').notNull(),
    chunkIndex: integer('chunk_index').notNull(),
    tgFileId: text('tg_file_id').notNull(),
    chunkSize: integer('chunk_size').notNull(),
    bucketId: text('bucket_id').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    groupIdx: index('idx_tg_chunks_group').on(table.groupId, table.chunkIndex),
  })
);

export type DbType = typeof import('./index').getDb;

export const searchHistory = sqliteTable(
  'search_history',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    query: text('query').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    userCreatedIdx: index('idx_search_history_user').on(table.userId, table.createdAt),
  })
);

export const fileVersions = sqliteTable(
  'file_versions',
  {
    id: text('id').primaryKey(),
    fileId: text('file_id')
      .notNull()
      .references(() => files.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    r2Key: text('r2_key').notNull(),
    size: integer('size').default(0).notNull(),
    mimeType: text('mime_type'),
    hash: text('hash'),
    refCount: integer('ref_count').default(1).notNull(),
    changeSummary: text('change_summary'),
    aiChangeSummary: text('ai_change_summary'),
    createdBy: text('created_by').references(() => users.id),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    fileCreatedIdx: index('idx_file_versions_file').on(table.fileId, table.createdAt),
    hashIdx: index('idx_file_versions_hash').on(table.hash),
    uniqueVersionIdx: uniqueIndex('idx_file_versions_unique').on(table.fileId, table.version),
  })
);

export const fileNotes = sqliteTable(
  'file_notes',
  {
    id: text('id').primaryKey(),
    fileId: text('file_id')
      .notNull()
      .references(() => files.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    content: text('content').notNull(),
    contentHtml: text('content_html'),
    isPinned: integer('is_pinned', { mode: 'boolean' }).notNull().default(false),
    version: integer('version').notNull().default(1),
    parentId: text('parent_id'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    deletedAt: text('deleted_at'),
  },
  (table) => ({
    fileDeletedIdx: index('idx_file_notes_file').on(table.fileId, table.deletedAt, table.createdAt),
    userIdx: index('idx_file_notes_user').on(table.userId, table.createdAt),
    pinnedIdx: index('idx_file_notes_pinned').on(table.fileId, table.isPinned),
  })
);

export const fileNoteHistory = sqliteTable(
  'file_note_history',
  {
    id: text('id').primaryKey(),
    noteId: text('note_id')
      .notNull()
      .references(() => fileNotes.id, { onDelete: 'cascade' }),
    content: text('content').notNull(),
    version: integer('version').notNull(),
    editedBy: text('edited_by').references(() => users.id),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    noteVersionIdx: index('idx_file_note_history_note').on(table.noteId, table.version),
  })
);

export const noteMentions = sqliteTable(
  'note_mentions',
  {
    id: text('id').primaryKey(),
    noteId: text('note_id')
      .notNull()
      .references(() => fileNotes.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    isRead: integer('is_read', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    userIdx: index('idx_note_mentions_user').on(table.userId, table.isRead),
    noteIdx: index('idx_note_mentions_note').on(table.noteId),
  })
);

export const apiKeys = sqliteTable(
  'api_keys',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    keyHash: text('key_hash').notNull().unique(),
    keyPrefix: text('key_prefix').notNull(),
    scopes: text('scopes').notNull(),
    lastUsedAt: text('last_used_at'),
    expiresAt: text('expires_at'),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    userIdx: index('idx_api_keys_user').on(table.userId, table.isActive),
    prefixIdx: index('idx_api_keys_prefix').on(table.keyPrefix),
    hashIdx: index('idx_api_keys_hash').on(table.keyHash),
  })
);

export const webhooks = sqliteTable(
  'webhooks',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    url: text('url').notNull(),
    secret: text('secret').notNull(),
    events: text('events').notNull(),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    lastStatus: integer('last_status'),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    userIdx: index('idx_webhooks_user').on(table.userId, table.isActive),
  })
);

export const notifications = sqliteTable(
  'notifications',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    title: text('title').notNull(),
    body: text('body'),
    data: text('data'),
    isRead: integer('is_read', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    userIdx: index('idx_notifications_user').on(table.userId, table.isRead, table.createdAt),
    typeIdx: index('idx_notifications_type').on(table.type),
  })
);

export const emailTokens = sqliteTable(
  'email_tokens',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    type: text('type').notNull(),
    code: text('code').notNull(),
    expiresAt: text('expires_at').notNull(),
    usedAt: text('used_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    userIdx: index('idx_email_tokens_user').on(table.userId, table.type),
    expiresIdx: index('idx_email_tokens_expires').on(table.expiresAt),
    codeIdx: index('idx_email_tokens_code').on(table.email, table.code, table.type),
  })
);

export const userStars = sqliteTable(
  'user_stars',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    fileId: text('file_id')
      .notNull()
      .references(() => files.id, { onDelete: 'cascade' }),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    uniqueIdx: uniqueIndex('idx_user_stars_unique').on(table.userId, table.fileId),
    userIdx: index('idx_user_stars_user').on(table.userId),
    fileIdIdx: index('idx_user_stars_file').on(table.fileId),
  })
);

export const aiProviders = sqliteTable(
  'ai_providers',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    protocol: text('protocol').notNull().default('openai_compatible'),
    apiEndpoint: text('api_endpoint'),
    apiKeyEncrypted: text('api_key_encrypted'),
    presetId: text('preset_id'),
    logoUrl: text('logo_url'),
    headersJson: text('headers_json'),
    discoveredModelsJson: text('discovered_models_json'),
    modelsSyncedAt: text('models_synced_at'),
    defaultInput: text('default_input').notNull().default('["text"]'),
    description: text('description'),
    thinkingConfig: text('thinking_config'),
    isSystem: integer('is_system', { mode: 'boolean' }).notNull().default(false),
    isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => ({
    userActiveIdx: index('idx_ai_providers_user_active').on(table.userId, table.isActive),
    userDefaultIdx: index('idx_ai_providers_user_default').on(table.userId, table.isDefault),
    userPresetIdx: index('idx_ai_providers_user_preset').on(table.userId, table.presetId),
    systemIdx: index('idx_ai_providers_system').on(table.isSystem),
  })
);

export const aiModels = sqliteTable(
  'ai_models',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    providerId: text('provider_id').references(() => aiProviders.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    provider: text('provider').notNull().default('workers_ai'),
    modelId: text('model_id').notNull(),
    contextWindow: integer('context_window'),
    maxOutputTokens: integer('max_output_tokens'),
    inputModalities: text('input_modalities').default('["text"]'),
    pricingJson: text('pricing_json'),
    metadataSource: text('metadata_source'),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    capabilities: text('capabilities').notNull().default('["chat","completion"]'),
    temperature: real('temperature').default(0.7),
    systemPrompt: text('system_prompt'),
    configJson: text('config_json').default('{}'),
    supportsThinking: integer('supports_thinking', { mode: 'boolean' }).default(false),
    thinkingParamFormat: text('thinking_param_format'),
    thinkingParamName: text('thinking_param_name'),
    thinkingEnabledValue: text('thinking_enabled_value'),
    thinkingDisabledValue: text('thinking_disabled_value'),
    thinkingNestedKey: text('thinking_nested_key'),
    disableThinkingForFeatures: text('disable_thinking_for_features').default(
      '["image_caption","image_tag","image_analysis","file_summary"]'
    ),
    isReadonly: integer('is_readonly', { mode: 'boolean' }).default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => ({
    userActiveIdx: index('idx_ai_models_user_active').on(table.userId, table.isActive),
    userProviderIdx: index('idx_ai_models_user_provider').on(table.userId, table.provider),
    providerIdx: index('idx_ai_models_provider').on(table.providerId),
    providerModelIdx: index('idx_ai_models_user_provider_model').on(table.userId, table.providerId, table.modelId),
  })
);

export const aiChatSessions = sqliteTable(
  'ai_chat_sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull().default('新对话'),
    modelId: text('model_id'),
    lastToolCallCount: integer('last_tool_call_count').default(0),
    totalTokensUsed: integer('total_tokens_used').default(0),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => ({
    userUpdatedIdx: index('idx_chat_sessions_user_updated').on(table.userId, table.updatedAt),
  })
);

export const aiChatMessages = sqliteTable(
  'ai_chat_messages',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => aiChatSessions.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    content: text('content').notNull(),
    sources: text('sources'),
    modelUsed: text('model_used'),
    latencyMs: integer('latency_ms'),
    toolCalls: text('tool_calls'),
    reasoning: text('reasoning'),
    inputTokens: integer('input_tokens').default(0),
    outputTokens: integer('output_tokens').default(0),
    aborted: integer('aborted', { mode: 'boolean' }).default(false),
    mentionedFiles: text('mentioned_files'),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    sessionCreatedIdx: index('idx_chat_messages_session_created').on(table.sessionId, table.createdAt),
  })
);

export type AiModel = typeof aiModels.$inferSelect;
export type AiChatSession = typeof aiChatSessions.$inferSelect;

export const aiTasks = sqliteTable(
  'ai_tasks',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    type: text('type').notNull(), // 'index' | 'summary' | 'tags'
    status: text('status').notNull().default('running'), // 'running' | 'completed' | 'failed' | 'cancelled'
    total: integer('total').notNull(),
    processed: integer('processed').notNull().default(0),
    failed: integer('failed').notNull().default(0),
    startedAt: text('started_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    completedAt: text('completed_at'),
    error: text('error'),
  },
  (table) => ({
    userTypeIdx: index('idx_ai_tasks_user_type').on(table.userId, table.type),
    statusIdx: index('idx_ai_tasks_status').on(table.status),
  })
);

export const aiConfig = sqliteTable(
  'ai_config',
  {
    id: text('id').primaryKey(),
    // 生产库 ai_config 在历史上被手工重建过，缺 user_id / value 两列（111–116 手工应用的后遗症）。
    // 这两列代码从未读写，声明在这里会让 Drizzle 的 select 带上它们，直接报
    // "table ai_config has no column named user_id" 并让 /system-config 500，因此不声明。
    key: text('key').notNull().unique(),
    category: text('category').notNull(),
    label: text('label').notNull(),
    description: text('description'),
    valueType: text('value_type').notNull().default('string'),
    stringValue: text('string_value'),
    numberValue: real('number_value'),
    booleanValue: integer('boolean_value', { mode: 'boolean' }).default(false),
    jsonValue: text('json_value'),
    defaultValue: text('default_value').notNull(),
    isSystem: integer('is_system', { mode: 'boolean' }).notNull().default(true),
    isEditable: integer('is_editable', { mode: 'boolean' }).notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => ({
    categoryIdx: index('idx_ai_config_category').on(table.category),
    keyIdx: index('idx_ai_config_key').on(table.key),
  })
);

/**
 * 运行时快照表：按 id 存多份 JSON，优先于代码内置快照。
 * - models_dev：前端「拉取 models.dev 快照」写入；
 * - model_rankings：设置页导入/URL 拉取的外部榜单写入。
 * 表缺失时自动回退内置快照。
 */
export const aiCatalogSnapshot = sqliteTable('ai_catalog_snapshot', {
  id: text('id').primaryKey(),
  payload: text('payload').notNull(),
  generatedAt: text('generated_at'),
  fetchedAt: text('fetched_at').notNull(),
  providerCount: integer('provider_count').notNull().default(0),
  modelCount: integer('model_count').notNull().default(0),
  source: text('source').notNull().default('models.dev'),
});

export type AiConfig = typeof aiConfig.$inferSelect;
export type File = typeof files.$inferSelect;

export const aiMemories = sqliteTable(
  'ai_memories',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    sessionId: text('session_id').notNull(),
    type: text('type').notNull().default('operation'),
    summary: text('summary').notNull(),
    embeddingId: text('embedding_id'),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    userCreatedIdx: index('idx_memories_user_created').on(table.userId, table.createdAt),
    userTypeIdx: index('idx_memories_user_type').on(table.userId, table.type),
    sessionIdx: index('idx_memories_session').on(table.userId, table.sessionId),
  })
);

// ═══════════════════════════════════════════════════════════════════════════
// AI 运行时（Agents SDK）相关表
// ═══════════════════════════════════════════════════════════════════════════

export const aiUsageEvents = sqliteTable(
  'ai_usage_events',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    sessionId: text('session_id'),
    requestId: text('request_id'),
    feature: text('feature').notNull().default('chat'),
    provider: text('provider').notNull(),
    modelId: text('model_id').notNull(),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    cachedTokens: integer('cached_tokens').notNull().default(0),
    latencyMs: integer('latency_ms').notNull().default(0),
    toolCalls: integer('tool_calls').notNull().default(0),
    status: text('status').notNull().default('completed'),
    errorCode: text('error_code'),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    userCreatedIdx: index('idx_ai_usage_user_created').on(table.userId, table.createdAt),
    userModelIdx: index('idx_ai_usage_user_model').on(table.userId, table.modelId),
    sessionIdx: index('idx_ai_usage_session').on(table.sessionId),
  })
);

export const aiQuotaCounters = sqliteTable(
  'ai_quota_counters',
  {
    userId: text('user_id').notNull(),
    /** 计数窗口：`day:YYYY-MM-DD` / `min:YYYY-MM-DDTHH:mm`（UTC） */
    windowKey: text('window_key').notNull(),
    requests: integer('requests').notNull().default(0),
    tokens: integer('tokens').notNull().default(0),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.userId, table.windowKey] }),
    updatedIdx: index('idx_ai_quota_counters_updated_at').on(table.updatedAt),
  })
);

/**
 * 模型批量探测 run：只记录可用性/延迟，不做质量评分。
 * 一个 run 覆盖多个模型；每个模型由队列消息独立执行，结果逐条落 result 表。
 */
export const aiModelProbeRuns = sqliteTable(
  'ai_model_probe_runs',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    status: text('status').notNull().default('pending'), // pending | running | completed | partial | failed
    repeats: integer('repeats').notNull().default(2),
    modelCount: integer('model_count').notNull().default(0),
    completedCount: integer('completed_count').notNull().default(0),
    createdAt: text('created_at').notNull(),
    finishedAt: text('finished_at'),
  },
  (table) => ({
    userCreatedIdx: index('idx_ai_model_probe_runs_user').on(table.userId, table.createdAt),
  })
);

/**
 * 单次探测结果（每个模型 × 每次重复一行）。
 * ttft_ms 仅文本流式可测；视觉模型只记录总延迟。
 */
export const aiModelProbeResults = sqliteTable(
  'ai_model_probe_results',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').notNull(),
    modelRowId: text('model_row_id').notNull(),
    modelKey: text('model_key').notNull(),
    modelName: text('model_name').notNull().default(''),
    provider: text('provider').notNull().default(''),
    repeatIndex: integer('repeat_index').notNull().default(0),
    ok: integer('ok', { mode: 'boolean' }).notNull().default(false),
    latencyMs: integer('latency_ms'),
    ttftMs: integer('ttft_ms'),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    runModelIdx: index('idx_ai_model_probe_results_run').on(table.runId, table.modelRowId),
  })
);

export const fileChunks = sqliteTable(
  'file_chunks',
  {
    id: text('id').primaryKey(),
    fileId: text('file_id').notNull(),
    chunkIndex: integer('chunk_index').notNull(),
    content: text('content').notNull(),
    contentHash: text('content_hash').notNull(),
    embeddingModel: text('embedding_model').notNull(),
    tokenCount: integer('token_count').notNull().default(0),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    fileChunkUnique: uniqueIndex('idx_file_chunks_file_index').on(table.fileId, table.chunkIndex),
    fileIdx: index('idx_file_chunks_file').on(table.fileId),
  })
);

export const aiTaskItems = sqliteTable(
  'ai_task_items',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id').notNull(),
    fileId: text('file_id').notNull(),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    error: text('error'),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => ({
    taskFileUnique: uniqueIndex('idx_ai_task_items_task_file').on(table.taskId, table.fileId),
    taskStatusIdx: index('idx_ai_task_items_task_status').on(table.taskId, table.status),
  })
);

// ═══════════════════════════════════════════════════════════════════════════
// 上传资产解析（IngestPolicy）
// 一次登记 + 按步骤排队；status 是派生值，读取时按 ai_tasks 重算并回写
// ═══════════════════════════════════════════════════════════════════════════

export const aiIngestAssets = sqliteTable(
  'ai_ingest_assets',
  {
    id: text('id').primaryKey(),
    fileId: text('file_id').notNull(),
    userId: text('user_id').notNull(),
    policy: text('policy').notNull().default('{}'),
    status: text('status').notNull().default('pending'), // pending | processing | ready | partial | failed
    taskIds: text('task_ids'),
    error: text('error'),
    attempts: integer('attempts').notNull().default(0),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => ({
    fileUnique: uniqueIndex('idx_ai_ingest_assets_file').on(table.fileId),
    userUpdatedIdx: index('idx_ai_ingest_assets_user').on(table.userId, table.updatedAt),
  })
);

export type AiIngestAsset = typeof aiIngestAssets.$inferSelect;

// ═══════════════════════════════════════════════════════════════════════════
// AI 文件整理批次（dry-run 计划 + 可撤销的移动记录）
// plan 存 JSON；moves 逐文件记录源/目标，撤销只按 moves 反向移动，不重算策略
// ═══════════════════════════════════════════════════════════════════════════

export const aiOrganizeBatches = sqliteTable(
  'ai_organize_batches',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    strategy: text('strategy').notNull(), // mixed | by_type | by_time
    scopeFolderId: text('scope_folder_id'),
    status: text('status').notNull().default('preview'), // preview | applied | reverted | failed
    plan: text('plan').notNull().default('[]'),
    createdAt: text('created_at').notNull(),
    appliedAt: text('applied_at'),
    revertedAt: text('reverted_at'),
  },
  (table) => ({
    userCreatedIdx: index('idx_ai_organize_batches_user').on(table.userId, table.createdAt),
  })
);

export const aiOrganizeMoves = sqliteTable(
  'ai_organize_moves',
  {
    id: text('id').primaryKey(),
    batchId: text('batch_id').notNull(),
    userId: text('user_id').notNull(),
    fileId: text('file_id').notNull(),
    fromParentId: text('from_parent_id'),
    toParentId: text('to_parent_id').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    batchIdx: index('idx_ai_organize_moves_batch').on(table.batchId),
  })
);

// ═══════════════════════════════════════════════════════════════════════════
// 任务编排内核（PlanRuntime）
// 事实源在 D1：DO 回收 / 断线 / 审批挂起后按 step 状态续跑
// ═══════════════════════════════════════════════════════════════════════════

export const aiTaskRuns = sqliteTable(
  'ai_task_runs',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id').notNull(),
    userId: text('user_id').notNull(),
    goal: text('goal').notNull(),
    status: text('status').notNull().default('running'),
    currentStepId: text('current_step_id'),
    totalSteps: integer('total_steps').notNull().default(0),
    completedSteps: integer('completed_steps').notNull().default(0),
    budgetUsed: integer('budget_used').notNull().default(0),
    checkpoint: text('checkpoint'),
    error: text('error'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    completedAt: text('completed_at'),
  },
  (table) => ({
    sessionIdx: index('idx_ai_task_runs_session').on(table.sessionId, table.createdAt),
    userStatusIdx: index('idx_ai_task_runs_user_status').on(table.userId, table.status),
  })
);

export const aiTaskSteps = sqliteTable(
  'ai_task_steps',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').notNull(),
    stepIndex: integer('step_index').notNull(),
    title: text('title').notNull(),
    toolName: text('tool_name'),
    status: text('status').notNull().default('pending'),
    input: text('input'),
    output: text('output'),
    error: text('error'),
    attempts: integer('attempts').notNull().default(0),
    idempotencyKey: text('idempotency_key'),
    startedAt: text('started_at'),
    completedAt: text('completed_at'),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => ({
    runIndexUnique: uniqueIndex('idx_ai_task_steps_run_index').on(table.runId, table.stepIndex),
    runStatusIdx: index('idx_ai_task_steps_run_status').on(table.runId, table.status),
  })
);

export const aiTaskEvents = sqliteTable(
  'ai_task_events',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').notNull(),
    stepId: text('step_id'),
    type: text('type').notNull(),
    payload: text('payload'),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    runCreatedIdx: index('idx_ai_task_events_run_created').on(table.runId, table.createdAt),
  })
);

export const aiFeatureConfig = sqliteTable(
  'ai_feature_config',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    feature: text('feature').notNull(),
    modelId: text('model_id'),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => ({
    userFeatureUnique: uniqueIndex('idx_ai_feature_config_user_feature').on(table.userId, table.feature),
  })
);

// 说明：files_fts 为 FTS5 虚拟表，Drizzle 不建模，见 migrations/110_ai_agents.sql

// ═══════════════════════════════════════════════════════════════════════════
// 团队协作相关表
// ═══════════════════════════════════════════════════════════════════════════

export const teams = sqliteTable(
  'teams',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    settings: text('settings').default('{}'),
    storageQuota: integer('storage_quota').default(5368709120),
    storageUsed: integer('storage_used').default(0).notNull(),
    defaultMemberRole: text('default_member_role').default('member'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => ({
    ownerIdx: index('idx_teams_owner').on(table.ownerId),
  })
);

export const teamMembers = sqliteTable(
  'team_members',
  {
    id: text('id').primaryKey(),
    teamId: text('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull().default('member'),
    addedBy: text('added_by').references(() => users.id),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    userIdx: index('idx_team_members_user').on(table.userId),
    teamIdx: index('idx_team_members_team').on(table.teamId),
    uniqueIdx: uniqueIndex('idx_team_members_unique').on(table.teamId, table.userId),
  })
);

export const teamResources = sqliteTable(
  'team_resources',
  {
    id: text('id').primaryKey(),
    teamId: text('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    fileId: text('file_id')
      .notNull()
      .references(() => files.id, { onDelete: 'cascade' }),
    mountedBy: text('mounted_by')
      .notNull()
      .references(() => users.id),
    mountedAt: text('mounted_at').notNull(),
    /** 挂载目标文件夹ID（NULL=根目录） */
    targetFolderId: text('target_folder_id'),
  },
  (table) => ({
    teamIdx: index('idx_team_resources_team').on(table.teamId),
    fileIdx: index('idx_team_resources_file').on(table.fileId),
    uniqueIdx: uniqueIndex('idx_team_resources_unique').on(table.teamId, table.fileId),
  })
);

export const permissionRequests = sqliteTable(
  'permission_requests',
  {
    id: text('id').primaryKey(),
    fileId: text('file_id')
      .notNull()
      .references(() => files.id, { onDelete: 'cascade' }),
    requesterId: text('requester_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    targetTeamId: text('target_team_id').references(() => teams.id, { onDelete: 'set null' }),
    requestedPermission: text('requested_permission').notNull().default('read'),
    reason: text('reason'),
    status: text('status').notNull().default('pending'),
    reviewedBy: text('reviewed_by').references(() => users.id),
    reviewedAt: text('reviewed_at'),
    reviewComment: text('review_comment'),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    requesterIdx: index('idx_permission_requests_requester').on(table.requesterId),
    statusIdx: index('idx_permission_requests_status').on(table.status),
    fileIdx: index('idx_permission_requests_file').on(table.fileId),
    targetTeamIdx: index('idx_permission_requests_target_team').on(table.targetTeamId),
  })
);

// 团队邀请表 — 支持链接邀请 + 邮件邀请
export const teamInvitations = sqliteTable(
  'team_invitations',
  {
    id: text('id').primaryKey(),
    teamId: text('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    invitedBy: text('invited_by')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    inviteToken: text('invite_token').notNull().unique(),
    inviteCode: text('invite_code').unique(),
    email: text('email'),
    role: text('role').notNull().default('member'),
    message: text('message'),
    expiresAt: text('expires_at'),
    acceptedBy: text('accepted_by').references(() => users.id, { onDelete: 'set null' }),
    acceptedAt: text('accepted_at'),
    status: text('status').notNull().default('pending'), // pending | accepted | expired | revoked
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    teamIdx: index('idx_team_invitations_team').on(table.teamId),
    tokenIdx: index('idx_team_invitations_token').on(table.inviteToken),
    statusIdx: index('idx_team_invitations_status').on(table.status),
    expiresIdx: index('idx_team_invitations_expires').on(table.expiresAt),
  })
);

// 团队活动流表 — 记录团队内操作审计
export const teamActivities = sqliteTable(
  'team_activities',
  {
    id: text('id').primaryKey(),
    teamId: text('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    resourceType: text('resource_type'),
    resourceId: text('resource_id'),
    details: text('details'),
    createdAt: text('created_at').notNull(),
  },
  (table) => ({
    teamIdx: index('idx_team_activities_team').on(table.teamId, table.createdAt),
    userIdx: index('idx_team_activities_user').on(table.userId),
    actionIdx: index('idx_team_activities_action').on(table.action),
  })
);

export const roleTemplates = sqliteTable('role_templates', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  permissions: text('permissions').notNull().default('[]'),
  isBuiltin: integer('is_builtin', { mode: 'boolean' }).notNull().default(false),
  description: text('description'),
  createdAt: text('created_at').notNull(),
});

// Socle 声明式组件包运行时安装记录 — 迁移文件 134 是唯一事实源，这里仅做类型推导
export const socleComponentPackages = sqliteTable('socle_component_packages', {
  name: text('name').primaryKey(),
  version: text('version').notNull(),
  specVersion: text('spec_version').notNull(),
  description: text('description').notNull().default(''),
  manifestsJson: text('manifests_json').notNull(),
  installedAt: text('installed_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});
