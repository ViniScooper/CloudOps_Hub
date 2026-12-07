import { CurrentUser, Server } from '../types'

export type NodeCapability =
  | 'exec'
  | 'docker'
  | 'nginx'
  | 'mysql'
  | 'cloudflare'
  | 'deploy'
  | 'env'
  | 'logs'
  | 'metrics'
  | 's23fe-metrics'
  | 'terminal-ws'
  | 'security'
  | 'drop-caches'
  | 'migration'
  | 'storage'
  | 'bots'

export type NodeKind = 'oracle-prod' | 'oracle-micro-02' | 's23fe-homelab' | 'custom'

export interface NodeProfile {
  kind: NodeKind
  serverId: string
  isOracleProd: boolean
  isMicro: boolean
  isS23: boolean
  isCustom: boolean
  isIsolatedNode: boolean
  sshPort: number
  sshUser: string
  httpTunnelPort?: number
  capabilities: readonly NodeCapability[]
}

const CAPABILITIES_BY_KIND: Record<NodeKind, readonly NodeCapability[]> = {
  'oracle-prod': [
    'exec', 'docker', 'nginx', 'mysql', 'cloudflare', 'deploy',
    'env', 'logs', 'metrics', 'security', 'drop-caches', 'migration', 'storage'
  ],
  'oracle-micro-02': [
    'exec', 'docker', 'nginx', 'logs', 'metrics', 'security', 'drop-caches', 'bots'
  ],
  's23fe-homelab': [
    'exec', 's23fe-metrics', 'terminal-ws'
  ],
  'custom': [
    'exec', 'docker', 'nginx', 'logs', 'metrics', 'drop-caches', 'env'
  ]
}

export function isS23Node(server?: Pick<Server, 'id'> | null): boolean {
  return server?.id === 's23fe-homelab'
}

export function isMicroNode(server?: Pick<Server, 'id' | 'ip'> | null): boolean {
  return server?.id === 'oracle-micro-02' || server?.ip === '137.131.187.54'
}

export function isOracleProdNode(server?: Pick<Server, 'id' | 'ip'> | null): boolean {
  return server?.id === 'oracle-prod' || server?.ip === '137.131.185.243'
}

export function getNodeKind(server?: Pick<Server, 'id' | 'ip'> | null): NodeKind {
  if (isS23Node(server)) return 's23fe-homelab'
  if (isMicroNode(server)) return 'oracle-micro-02'
  if (isOracleProdNode(server)) return 'oracle-prod'
  return 'custom'
}

export function getNodeProfile(server?: Server | null): NodeProfile {
  const kind = getNodeKind(server)
  const isS23 = kind === 's23fe-homelab'
  const isMicro = kind === 'oracle-micro-02'
  const isOracleProd = kind === 'oracle-prod'
  const isCustom = kind === 'custom'
  return {
    kind,
    serverId: server?.id || '',
    isOracleProd,
    isMicro,
    isS23,
    isCustom,
    isIsolatedNode: isS23 || isMicro || isCustom,
    sshPort: isS23 ? 18022 : (server?.sshPort || server?.port || 22),
    sshUser: isS23 ? 'u0_a719' : (server?.sshUser || server?.user || 'ubuntu'),
    ...(isS23 ? { httpTunnelPort: 18080 } : {}),
    capabilities: CAPABILITIES_BY_KIND[kind]
  }
}

export function nodeHasCapability(server: Server | null | undefined, capability: NodeCapability): boolean {
  if (!server) return false
  return getNodeProfile(server).capabilities.includes(capability)
}

export function getExecTarget(server: Server) {
  const profile = getNodeProfile(server)
  return {
    ip: server.ip,
    port: profile.sshPort,
    user: profile.sshUser,
    serverId: server.id
  }
}

export function getUserScopeId(user?: CurrentUser | null): string {
  return user?.id || user?.email || 'guest'
}

export function getServersStorageKey(user: CurrentUser | null | undefined, isMaster: boolean): string {
  return isMaster ? 'cloudops_servers' : `cloudops_servers_${getUserScopeId(user)}`
}

export function getActiveServerStorageKey(user?: CurrentUser | null): string {
  return `cloudops_active_server_id_${getUserScopeId(user)}`
}

export function getSshKeyStorageKey(user: CurrentUser | null | undefined, isMaster: boolean): string {
  return isMaster ? 'cloudops_ssh_key' : `cloudops_ssh_key_${user?.id || 'guest'}`
}

export function getContainersStorageKey(server?: Pick<Server, 'id'> | null): string {
  return `cloudops_containers_${server?.id || 'default'}`
}

export function getProxiesStorageKey(server?: Pick<Server, 'id'> | null): string {
  return `cloudops_proxies_${server?.id || 'default'}`
}

export function getCloudflareDomainsStorageKey(server?: Pick<Server, 'id' | 'ip'> | null): string {
  const kind = getNodeKind(server)
  if (kind === 's23fe-homelab') return 'cloudops_domains_s23fe'
  if (kind === 'oracle-micro-02') return 'cloudops_domains_micro02'
  if (kind === 'oracle-prod') return 'cloudops_domains_bytedata'
  return `cloudops_domains_${server?.id || 'custom'}`
}

export function getStorageFilesKey(server?: Pick<Server, 'id' | 'ip'> | null): string {
  const kind = getNodeKind(server)
  if (kind === 's23fe-homelab') return 'cloudops_storage_files_s23fe'
  if (kind === 'oracle-micro-02') return 'cloudops_storage_files_micro02'
  if (kind === 'oracle-prod') return 'cloudops_storage_files'
  return `cloudops_storage_files_${server?.id || 'custom'}`
}

export function getEnvVarsStorageKey(server: Pick<Server, 'id'> | null | undefined, projectId: string): string {
  return `cloudops_env_vars_${server?.id || 'default'}_${projectId}`
}
