/**
 * OPFS Storage message type constants
 */

export const OPFS_MESSAGE_TYPE_INIT = "init"
export const OPFS_MESSAGE_TYPE_APPEND = "append"
export const OPFS_MESSAGE_TYPE_APPEND_BATCH = "append_batch"
export const OPFS_MESSAGE_TYPE_FLUSH = "flush"
export const OPFS_MESSAGE_TYPE_METADATA = "metadata"
export const OPFS_MESSAGE_TYPE_SAVE_METADATA = "saveMetadata"
export const OPFS_MESSAGE_TYPE_READ = "read"
export const OPFS_MESSAGE_TYPE_CLEAR = "clear"
export const OPFS_MESSAGE_TYPE_DELETE = "delete"
export const OPFS_MESSAGE_TYPE_INFO = "info"

export const OPFS_RESPONSE_TYPE_WRITE_COMPLETE = "write_complete"
export const OPFS_RESPONSE_TYPE_WRITE_ERROR = "write_error"