'use client'

import React, { createContext, useContext, useState, useEffect, useRef, ReactNode } from 'react'
import { Server as ServerType, ContainerItem, BucketItem, ProxyHost, CurrentUser, ScraperData, DockerAction } from '../types'
import { getApiUrl } from '../lib/api'
import {
  getActiveServerStorageKey,
  getContainersStorageKey,
  getNodeProfile,
  getProxiesStorageKey,
  getServersStorageKey,
  isOracleProdNode,
  isS23Node,
  nodeHasCapability,
} from '../lib/nodeCapabilities'

export function isAdminOrMaster(user?: CurrentUser | null): boolean {
  return (
    user?.role === 'admin' ||
    user?.role === 'master' ||
    (user?.email || '').trim().toLowerCase() === 'vviniciuslourenco@gmail.com'
  )
}

export const ADMIN_ONLY_TABS = new Set([
  'Monitoramento & Logs',
  'Odisseu AI',
  'Conectores Hub',
  'Tunnels',
  'Storage',
  'Cofre & Variáveis',
  'Variáveis (.env)',
  'Deploy',
  'Vercel Frontend',
  'Render Backend',
  'Robôs & Bots da VM',
  'VM Scraper',
  'Migração Multi-Cloud',
  'Usuários & Aprovações',
  'Aprovações & Usuários',
])

export const initialServers: ServerType[] = [
  { id: 'oracle-prod', name: 'instance-bytedata', provider: 'Oracle Cloud (Always Free)', region: 'sa-saopaulo-1 (GRU)', ip: '137.131.185.243', status: 'Healthy', type: 'AMD EPYC (2 vCPUs)', cpu: '18', ram: '42', ramUsed: '401', ramTotal: '956', cacheUsed: '233', cachePct: '24', disk: '34', diskUsed: '15', diskTotal: '45', color: 'oracle' },
  { id: 'oracle-micro-02', name: 'cloudops-micro-02', provider: 'Oracle Cloud (Always Free)', region: 'sa-saopaulo-1 (GRU)', ip: '137.131.187.54', status: 'Healthy', type: 'VM.Standard.E2.1.Micro', cpu: '2', ram: '21', ramUsed: '207', ramTotal: '956', cacheUsed: '278', cachePct: '29', disk: '5', diskUsed: '2.4', diskTotal: '49', color: 'oracle' },
  { id: 's23fe-homelab', name: 'Galaxy S23 FE (Ubuntu)', provider: 'Edge Homelab (Reverse SSH)', region: 'Recife · Túnel Fixo (:18022)', ip: '127.0.0.1', status: 'Healthy', type: 'ARM64 aarch64 (Ubuntu 26.04)', cpu: '12', ram: '65', ramUsed: '3716', ramTotal: '5628', cacheUsed: '1800', cachePct: '32', disk: '50', diskUsed: '53', diskTotal: '107', color: 'emerald' }
]

export const initialContainers: ContainerItem[] = [
  { name: 'financeiro_backend', image: 'node:20-alpine', status: 'Running', port: '3006:3006', cpu: '0.1%', memory: '42.5 MB', color: 'emerald' },
  { name: 'financeiro_tunnel', image: 'cloudflare/cloudflared', status: 'Running', port: 'Tunnel (FinControl)', cpu: '0.1%', memory: '30.1 MB', color: 'emerald' },
  { name: 'furdunco_backend', image: 'node:20-alpine', status: 'Running', port: '3004:3001', cpu: '0.1%', memory: '38.2 MB', color: 'emerald' },
  { name: 'boteco_backend', image: 'node:20-alpine', status: 'Running', port: '3002:3001', cpu: '0.0%', memory: '33.6 MB', color: 'emerald' },
  { name: 'boteco_db', image: 'mysql:8.0 (Buffer 64M)', status: 'Running', port: '3306:3306', cpu: '0.5%', memory: '9.2 MB', color: 'emerald' },
  { name: 'boteco_tunnel', image: 'cloudflare/cloudflared', status: 'Running', port: 'Tunnel', cpu: '0.1%', memory: '31.3 MB', color: 'emerald' },
  { name: 'nginx-manager-nginx-1', image: 'nginx:alpine', status: 'Running', port: '80:80', cpu: '0.0%', memory: '1.5 MB', color: 'emerald' },
  { name: 'plataforma_ingles_api', image: 'node:18', status: 'Running', port: '3003:3002', cpu: '0.0%', memory: '23.8 MB', color: 'emerald' },
  { name: 'lottus-api (PM2)', image: 'node/pm2', status: 'Online', port: '3001', cpu: '0.0%', memory: '35.5 MB', color: 'emerald' },
]

export const initialBuckets: BucketItem[] = [
  { name: 'furdunco-fotos', visibility: 'Public (ObjectRead)', tier: 'Standard Always Free', region: 'sa-saopaulo-1', count: '95 objetos (102 pratos)', size: '18.4 MB', url: 'https://objectstorage.sa-saopaulo-1.oraclecloud.com/n/gr88wz9mdro0/b/furdunco-fotos/o/' },
  { name: 'boteco-sivirino-fotos', visibility: 'Public (ObjectRead)', tier: 'Standard Always Free', region: 'sa-saopaulo-1', count: '142 objetos', size: '1.4 GB', url: 'https://objectstorage.sa-saopaulo-1.oraclecloud.com/n/gr88wz9mdro0/b/boteco-sivirino-fotos/o/' },
  { name: 'boteco-db-backups', visibility: 'Private', tier: 'Archive', region: 'sa-saopaulo-1', count: '14 dumps (.sql.gz)', size: '420 MB', url: 'Private Vault' },
]

export const initialProxies: ProxyHost[] = [
  { domain: 'furdunco-cafe-cultura.vercel.app', forward: 'http://127.0.0.1:3004 (/furdunco-api)', ssl: 'Vercel Edge TLS (Ativo)', status: 'Online' },
  { domain: 'cardapio.botecosivirino.com.br', forward: 'http://127.0.0.1:3002', ssl: 'Let\'s Encrypt (Ativo)', status: 'Online' },
  { domain: 'api.lottus.com.br', forward: 'http://127.0.0.1:3001', ssl: 'Let\'s Encrypt (Ativo)', status: 'Online' },
  { domain: 'ingles.plataforma.com.br', forward: 'http://127.0.0.1:3003', ssl: 'Auto-Renew', status: 'Warning' },
]

interface WorkspaceContextType {
  active: string
  setActive: (tab: string) => void
  sidebarOpen: boolean
  setSidebarOpen: (open: boolean) => void
  sidebarCollapsed: boolean
  setSidebarCollapsed: (collapsed: boolean | ((prev: boolean) => boolean)) => void
  currentUser: CurrentUser | null
  setCurrentUser: (user: CurrentUser | null) => void
  serverList: ServerType[]
  setServerList: React.Dispatch<React.SetStateAction<ServerType[]>>
  server: ServerType | null
  setServer: React.Dispatch<React.SetStateAction<ServerType | null>>
  ociCreds: any
  setOciCreds: (creds: any) => void
  containers: ContainerItem[]
  setContainers: React.Dispatch<React.SetStateAction<ContainerItem[]>>
  buckets: BucketItem[]
  setBuckets: React.Dispatch<React.SetStateAction<BucketItem[]>>
  proxyHosts: ProxyHost[]
  setProxyHosts: React.Dispatch<React.SetStateAction<ProxyHost[]>>
  refreshed: boolean
  setRefreshed: (refreshed: boolean) => void
  serverMenu: boolean
  setServerMenu: (menu: boolean) => void
  topbarServerMenu: boolean
  setTopbarServerMenu: (menu: boolean) => void
  action: string
  doAction: (label: string) => void
  cloudShellOpen: boolean
  setCloudShellOpen: (open: boolean) => void
  connectModalOpen: boolean
  setConnectModalOpen: (open: boolean) => void
  cloudflareModalOpen: boolean
  setCloudflareModalOpen: (open: boolean) => void
  isDroppingCache: boolean
  pendingRequestsCount: number
  scraperData: ScraperData
  scraperLoading: boolean
  setScraperLoading: (loading: boolean) => void
  handleDropCaches: () => Promise<void>
  handleSwitchServer: (item: ServerType) => void
  handleDockerAction: (containerName: string, action: DockerAction) => Promise<void>
  fetchLiveContainers: (targetServer?: ServerType | null) => Promise<void>
  fetchLiveSystemMetrics: (targetServer?: ServerType | null) => Promise<void>
  fetchLiveNginxHosts: (targetServer?: ServerType | null) => Promise<void>
  isMasterUser: boolean
  isAdminUser: boolean
}

const WorkspaceContext = createContext<WorkspaceContextType | undefined>(undefined)

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [active, setActive] = useState('Dashboard')
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [currentUser, setCurrentUser] = useState<CurrentUser | null>(null)

  const [serverList, setServerList] = useState<ServerType[]>([])
  const [server, setServer] = useState<ServerType | null>(null)
  const [ociCreds, setOciCreds] = useState<any>(null)
  const [containers, setContainers] = useState<ContainerItem[]>([])
  const [buckets, setBuckets] = useState<BucketItem[]>([])
  const [proxyHosts, setProxyHosts] = useState<ProxyHost[]>([])
  const [refreshed, setRefreshed] = useState(false)
  const [serverMenu, setServerMenu] = useState(false)
  const [topbarServerMenu, setTopbarServerMenu] = useState(false)
  const [action, setAction] = useState('')
  const [cloudShellOpen, setCloudShellOpen] = useState(false)
  const [connectModalOpen, setConnectModalOpen] = useState(false)
  const [cloudflareModalOpen, setCloudflareModalOpen] = useState(false)
  const [isDroppingCache, setIsDroppingCache] = useState(false)
  const [pendingRequestsCount, setPendingRequestsCount] = useState(0)

  const activeServerIdRef = useRef<string | null>(null)
  const containersAbortRef = useRef<AbortController | null>(null)
  const metricsAbortRef = useRef<AbortController | null>(null)
  const nginxAbortRef = useRef<AbortController | null>(null)

  const isAdminUser = isAdminOrMaster(currentUser)
  const isMasterUser = isAdminUser

  const [scraperData, setScraperData] = useState<ScraperData>({
    isRunning: false,
    status: 'Idle',
    attempts: 0,
    successfulVm: null,
    lastAttemptAt: null,
    currentProfile: null,
    logs: [],
    profiles: [],
    profileIndex: 0,
    intervalSeconds: 30
  })
  const [scraperLoading, setScraperLoading] = useState(false)

  const doAction = (label: string) => {
    setAction(label)
    setTimeout(() => setAction(''), 2500)
  }

  // Polling do status do Scraper (somente admin/master)
  useEffect(() => {
    if (!currentUser || !isAdminUser) return

    const fetchScraperStatus = async () => {
      if (!localStorage.getItem('cloudops_token') && !sessionStorage.getItem('cloudops_token')) return
      try {
        const res = await fetch(getApiUrl('/api/oracle/scraper/status'))
        if (res.ok) {
          const data = await res.json()
          setScraperData(data)
        }
      } catch (err) {}
    }

    fetchScraperStatus()
    const interval = setInterval(fetchScraperStatus, 3000)
    return () => clearInterval(interval)
  }, [currentUser, isAdminUser])

  // Guarda de rota RBAC para impedir abas admin para usuários padrão
  useEffect(() => {
    if ((!currentUser || !isAdminUser) && ADMIN_ONLY_TABS.has(active)) {
      setActive('Dashboard')
    }
  }, [currentUser, isAdminUser, active])

  // Validação ativa da sessão
  useEffect(() => {
    const validateActiveSession = async () => {
      const token = localStorage.getItem('cloudops_token') || sessionStorage.getItem('cloudops_token')
      const savedUserStr = localStorage.getItem('cloudops_user') || sessionStorage.getItem('cloudops_user')

      if (!token) {
        setCurrentUser(null)
        localStorage.removeItem('cloudops_user')
        sessionStorage.removeItem('cloudops_user')
        return
      }

      try {
        const res = await fetch(getApiUrl('/api/auth/me'), {
          headers: { Authorization: `Bearer ${token}` }
        })
        const data = await res.json().catch(() => ({}))

        if (res.ok && data.success && data.user) {
          setCurrentUser(data.user)
          localStorage.setItem('cloudops_user', JSON.stringify(data.user))
        } else {
          console.warn('[CloudOps Hub] Sessão expirada ou segredo rotacionado. Forçando logout...')
          setCurrentUser(null)
          localStorage.removeItem('cloudops_user')
          localStorage.removeItem('cloudops_token')
          sessionStorage.removeItem('cloudops_user')
          sessionStorage.removeItem('cloudops_token')
        }
      } catch (err) {
        if (savedUserStr && !currentUser) {
          try {
            setCurrentUser(JSON.parse(savedUserStr))
          } catch {}
        }
      }
    }

    validateActiveSession()
  }, [])

  function applyServerState(targetServer: ServerType | null, isMasterFlag: boolean) {
    activeServerIdRef.current = targetServer?.id ?? null
    setServer(targetServer)

    if (!targetServer) {
      setContainers([])
      setProxyHosts([])
      setBuckets([])
      return
    }

    const profile = getNodeProfile(targetServer)
    if (profile.isS23) {
      setContainers([])
      setProxyHosts([])
      setBuckets([])
    } else if (profile.isMicro) {
      const savedContainers = typeof window !== 'undefined' ? localStorage.getItem(getContainersStorageKey(targetServer)) : null
      if (savedContainers) {
        try { setContainers(JSON.parse(savedContainers)) } catch { setContainers([]) }
      } else {
        setContainers([
          {
            name: 'nginx-proxy',
            image: 'nginx:alpine',
            port: '80:80, 443:443',
            status: 'Running',
            cpu: '0.1%',
            memory: '6.5 MB',
            color: 'emerald'
          }
        ])
      }
      const savedProxies = typeof window !== 'undefined' ? localStorage.getItem(getProxiesStorageKey(targetServer)) : null
      if (savedProxies) {
        try { setProxyHosts(JSON.parse(savedProxies)) } catch { setProxyHosts([]) }
      } else {
        setProxyHosts([
          {
            domain: '137.131.187.54',
            forward: '127.0.0.1:80',
            ssl: 'Nginx Edge Proxy',
            status: 'Active'
          }
        ])
      }
      setBuckets([])
    } else if (profile.isOracleProd && isMasterFlag) {
      const savedContainers =
        typeof window !== 'undefined'
          ? localStorage.getItem(getContainersStorageKey(targetServer)) || localStorage.getItem('cloudops_containers')
          : null
      if (savedContainers) {
        try { setContainers(JSON.parse(savedContainers)) } catch { setContainers(initialContainers) }
      } else {
        setContainers(initialContainers)
      }

      const savedBuckets = typeof window !== 'undefined' ? localStorage.getItem('cloudops_buckets') : null
      if (savedBuckets) {
        try { setBuckets(JSON.parse(savedBuckets)) } catch { setBuckets(initialBuckets) }
      } else {
        setBuckets(initialBuckets)
      }

      const savedProxies =
        typeof window !== 'undefined'
          ? localStorage.getItem(getProxiesStorageKey(targetServer)) || localStorage.getItem('cloudops_proxies')
          : null
      if (savedProxies) {
        try { setProxyHosts(JSON.parse(savedProxies)) } catch { setProxyHosts(initialProxies) }
      } else {
        setProxyHosts(initialProxies)
      }
    } else {
      const savedContainers = typeof window !== 'undefined' ? localStorage.getItem(getContainersStorageKey(targetServer)) : null
      if (savedContainers) {
        try { setContainers(JSON.parse(savedContainers)) } catch { setContainers([]) }
      } else {
        setContainers([])
      }
      const savedProxies = typeof window !== 'undefined' ? localStorage.getItem(getProxiesStorageKey(targetServer)) : null
      if (savedProxies) {
        try { setProxyHosts(JSON.parse(savedProxies)) } catch { setProxyHosts([]) }
      } else {
        setProxyHosts([])
      }
      setBuckets([])
    }

    fetchLiveSystemMetrics(targetServer)
    if (nodeHasCapability(targetServer, 'docker')) {
      fetchLiveContainers(targetServer)
    }
    if (nodeHasCapability(targetServer, 'nginx')) {
      fetchLiveNginxHosts(targetServer)
    }
  }

  // Carrega servidores e configurações associadas ao usuário
  useEffect(() => {
    let cancelled = false
    const u = currentUser
    const isMaster = isAdminOrMaster(u)
    const storageKey = getServersStorageKey(u, isMaster)
    const activeServerKey = getActiveServerStorageKey(u)

    let activeServers: ServerType[] = isMaster ? [...initialServers] : []
    try {
      const savedServers = typeof window !== 'undefined' ? localStorage.getItem(storageKey) : null
      if (savedServers) {
        try {
          const parsed = JSON.parse(savedServers)
          if (Array.isArray(parsed) && parsed.length > 0) {
            if (isMaster) {
              const missingDefaults = initialServers.filter(def => !parsed.some((p: ServerType) => p.id === def.id))
              activeServers = [...parsed, ...missingDefaults]
            } else {
              activeServers = parsed
            }
          }
        } catch {}
      }

      setServerList(activeServers)

      const savedActiveId = typeof window !== 'undefined' ? localStorage.getItem(activeServerKey) : null
      if (activeServers.length > 0) {
        const targetServer =
          (savedActiveId && activeServers.find(s => s.id === savedActiveId || s.name === savedActiveId || s.ip === savedActiveId)) ||
          activeServers[0]
        applyServerState(targetServer, isMaster)
      } else {
        applyServerState(null, isMaster)
      }

      if (isMaster && typeof window !== 'undefined') {
        const savedOci = localStorage.getItem('cloudops_oci')
        if (savedOci) {
          try { setOciCreds(JSON.parse(savedOci)) } catch {}
        }
      } else {
        setOciCreds(null)
      }
    } catch (e) {
      console.error('Erro ao ler localStorage', e)
    }

    const token =
      typeof window !== 'undefined'
        ? localStorage.getItem('cloudops_token') || sessionStorage.getItem('cloudops_token')
        : null

    if (u && token) {
      ;(async () => {
        try {
          const res = await fetch(getApiUrl('/api/user/servers'))
          if (!res.ok || cancelled) return
          const data = await res.json().catch(() => ({}))
          if (cancelled || !data.success || !Array.isArray(data.servers)) return

          const normalized: ServerType[] = data.servers.map((srv: any) => ({
            id: srv.id,
            name: srv.name,
            provider: srv.provider || 'VPS / Nuvem Própria',
            region: srv.region || 'Custom SSH',
            ip: srv.ip,
            port: srv.port || 22,
            sshPort: srv.port || 22,
            user: srv.user || 'ubuntu',
            sshUser: srv.user || 'ubuntu',
            status: srv.status || 'Healthy',
            type: srv.type || 'Linux SSH',
            cpu: srv.cpu || '0',
            ram: srv.ram || '0',
            ramUsed: srv.ramUsed || '0',
            ramTotal: srv.ramTotal || '0',
            disk: srv.disk || '0',
            diskUsed: srv.diskUsed || '0',
            diskTotal: srv.diskTotal || '0',
            color: srv.color || 'oracle',
          }))

          if (cancelled) return
          const mergedMap = new Map<string, ServerType>()
          for (const s of activeServers) mergedMap.set(s.id, s)
          for (const s of normalized) {
            if (!mergedMap.has(s.id)) mergedMap.set(s.id, s)
          }
          const merged = Array.from(mergedMap.values())
          setServerList(merged)
          try {
            localStorage.setItem(storageKey, JSON.stringify(merged))
          } catch {}

          if (!activeServerIdRef.current && merged.length > 0) {
            const savedActiveId = localStorage.getItem(activeServerKey)
            const targetServer =
              (savedActiveId && merged.find(s => s.id === savedActiveId || s.name === savedActiveId)) ||
              merged[0]
            applyServerState(targetServer, isMaster)
          }
        } catch {}
      })()
    }

    return () => {
      cancelled = true
    }
  }, [currentUser])

  async function fetchLiveContainers(targetServer?: ServerType | null) {
    const s = targetServer || server
    if (!s) return
    if (!nodeHasCapability(s, 'docker')) {
      setContainers([])
      return
    }

    containersAbortRef.current?.abort()
    const controller = new AbortController()
    containersAbortRef.current = controller

    const query = `ip=${encodeURIComponent(s.ip || '')}&serverId=${encodeURIComponent(s.id)}`
    try {
      const res = await fetch(getApiUrl(`/api/docker/containers?${query}`), { signal: controller.signal })
      if (controller.signal.aborted || activeServerIdRef.current !== s.id) return
      if (res.ok) {
        const data = await res.json().catch(() => ({}))
        if (controller.signal.aborted || activeServerIdRef.current !== s.id) return
        if (data.success && Array.isArray(data.containers)) {
          setContainers(data.containers)
          if (typeof window !== 'undefined' && s?.id) {
            localStorage.setItem(getContainersStorageKey(s), JSON.stringify(data.containers))
          }
        }
      }
    } catch (e: any) {
      if (e?.name === 'AbortError') return
    }
  }

  async function fetchLiveSystemMetrics(targetServer?: ServerType | null) {
    const s = targetServer || server
    if (!s) return

    metricsAbortRef.current?.abort()
    const controller = new AbortController()
    metricsAbortRef.current = controller

    const endpoint = isS23Node(s)
      ? `/api/servers/s23fe-metrics?serverId=${encodeURIComponent(s.id)}`
      : `/api/system/metrics?ip=${encodeURIComponent(s.ip || '')}&serverId=${encodeURIComponent(s.id)}`

    const startedAt = Date.now()
    const markOffline = () => {
      const checkedAt = new Date().toLocaleTimeString('pt-BR')
      setServer((prev: any) => (prev && prev.id === s.id ? { ...prev, status: 'Offline', lastCheckedAt: checkedAt, latencyMs: null } : prev))
      setServerList((prevList: any[]) =>
        prevList.map(srv => (srv.id === s.id ? { ...srv, status: 'Offline', lastCheckedAt: checkedAt, latencyMs: null } : srv))
      )
    }

    try {
      const res = await fetch(getApiUrl(endpoint), { signal: controller.signal })
      if (controller.signal.aborted || activeServerIdRef.current !== s.id) return
      const latencyMs = Date.now() - startedAt
      const checkedAt = new Date().toLocaleTimeString('pt-BR')
      if (res.ok) {
        const data = await res.json().catch(() => ({}))
        if (controller.signal.aborted || activeServerIdRef.current !== s.id) return
        if (data.success && data.metrics) {
          const m = data.metrics
          setServer((prev: any) => {
            if (!prev || prev.id !== s.id) return prev
            return {
              ...prev,
              cpu: m.cpu,
              ram: m.ram,
              ramUsed: m.ramUsed,
              ramTotal: m.ramTotal,
              cacheUsed: m.cacheUsed,
              cachePct: m.cachePct,
              disk: m.disk,
              diskUsed: m.diskUsed,
              diskTotal: m.diskTotal,
              uptime: m.uptime || prev.uptime,
              status: m.status || 'Healthy',
              lastCheckedAt: checkedAt,
              latencyMs
            }
          })
          setServerList((prevList: any[]) =>
            prevList.map(srv => {
              if (srv.id === s.id) {
                return {
                  ...srv,
                  cpu: m.cpu,
                  ram: m.ram,
                  ramUsed: m.ramUsed,
                  ramTotal: m.ramTotal,
                  cacheUsed: m.cacheUsed,
                  cachePct: m.cachePct,
                  disk: m.disk,
                  diskUsed: m.diskUsed,
                  diskTotal: m.diskTotal,
                  uptime: m.uptime || srv.uptime,
                  status: m.status || 'Healthy',
                  lastCheckedAt: checkedAt,
                  latencyMs
                }
              }
              return srv
            })
          )
        } else {
          markOffline()
        }
      } else {
        markOffline()
      }
    } catch (e: any) {
      if (e?.name === 'AbortError') return
      markOffline()
    }
  }

  async function fetchLiveNginxHosts(targetServer?: ServerType | null) {
    const s = targetServer || server
    if (!s) return
    if (!nodeHasCapability(s, 'nginx')) {
      setProxyHosts([])
      return
    }

    nginxAbortRef.current?.abort()
    const controller = new AbortController()
    nginxAbortRef.current = controller

    const query = `ip=${encodeURIComponent(s.ip || '')}&serverId=${encodeURIComponent(s.id)}`
    try {
      const res = await fetch(getApiUrl(`/api/nginx/hosts?${query}`), { signal: controller.signal })
      if (controller.signal.aborted || activeServerIdRef.current !== s.id) return
      if (res.ok) {
        const data = await res.json().catch(() => ({}))
        if (controller.signal.aborted || activeServerIdRef.current !== s.id) return
        if (data.success && Array.isArray(data.proxies)) {
          setProxyHosts(data.proxies)
          if (typeof window !== 'undefined' && s?.id) {
            localStorage.setItem(getProxiesStorageKey(s), JSON.stringify(data.proxies))
          }
        }
      }
    } catch (e: any) {
      if (e?.name === 'AbortError') return
    }
  }

  const handleDropCaches = async () => {
    if (!server || !nodeHasCapability(server, 'drop-caches')) {
      doAction('Ação drop_caches não suportada neste nó.')
      return
    }
    const targetId = server.id
    const targetIp = server.ip
    setIsDroppingCache(true)
    doAction(`Otimizando memória... executando drop_caches na VM ${server.name || targetIp || ''}`)
    try {
      const res = await fetch(getApiUrl('/api/servers/drop-caches'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ip: targetIp, serverId: targetId })
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok && data.success && data.server) {
        if (activeServerIdRef.current === targetId) {
          setServer(prev => (prev && prev.id === targetId ? { ...prev, ...data.server } : prev))
        }
        setServerList(prevList => prevList.map(s => (s.id === targetId ? { ...s, ...data.server } : s)))
        try {
          const storageKey = getServersStorageKey(currentUser, isAdminUser)
          const currentList = JSON.parse(localStorage.getItem(storageKey) || '[]')
          if (Array.isArray(currentList) && currentList.length > 0) {
            const newList = currentList.map((s: any) => (s.id === targetId ? { ...s, ...data.server } : s))
            localStorage.setItem(storageKey, JSON.stringify(newList))
          }
        } catch {}
        doAction('Memória RAM otimizada! Cache do kernel liberado com sucesso.')
      } else {
        doAction(`Erro ao liberar cache: ${data.error || `HTTP ${res.status}`}`)
      }
    } catch (err: any) {
      doAction(`Erro ao conectar com o backend: ${err.message}`)
    } finally {
      setIsDroppingCache(false)
    }
  }

  const handleSwitchServer = (item: ServerType) => {
    activeServerIdRef.current = item.id
    setServerMenu(false)
    setTopbarServerMenu(false)
    if (typeof window !== 'undefined') {
      localStorage.setItem(getActiveServerStorageKey(currentUser), item.id)
    }
    doAction(`Contexto alterado para ${item.name}`)
    applyServerState(item, isAdminUser)
  }

  const handleDockerAction = async (containerName: string, dockerAction: DockerAction) => {
    if (!server || !nodeHasCapability(server, 'docker')) {
      doAction('Docker não disponível neste nó.')
      return
    }
    const actionLabel = dockerAction === 'start' ? 'Iniciando' : dockerAction === 'stop' ? 'Parando' : dockerAction === 'pause' ? 'Pausando' : dockerAction === 'unpause' ? 'Retomando' : 'Reiniciando'
    doAction(`${actionLabel} container ${containerName}...`)
    try {
      const res = await fetch(getApiUrl('/api/docker/action'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ container: containerName, action: dockerAction, ip: server.ip, serverId: server.id })
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok && data.success) {
        doAction(`✅ Container ${containerName}: ${dockerAction} executado com sucesso! (Status: ${data.status})`)
        setContainers(prev => prev.map(c => {
          if (c.name === containerName) {
            const isUp = dockerAction === 'start' || dockerAction === 'unpause' || (dockerAction === 'restart' && data.status !== 'exited')
            return {
              ...c,
              status: isUp ? 'Running' : 'Exited',
              color: isUp ? 'emerald' : 'red'
            }
          }
          return c
        }))
      } else {
        doAction(`Erro ao executar ${dockerAction}: ${data.error || `HTTP ${res.status}`}`)
      }
    } catch (err: any) {
      doAction(`Falha na requisição Docker: ${err.message}`)
    }
  }

  // Polling periódico do servidor ativo
  useEffect(() => {
    if (!server) return

    if (active === 'Dashboard') {
      fetchLiveSystemMetrics(server)
      if (nodeHasCapability(server, 'docker')) {
        fetchLiveContainers(server)
      }
      const interval = setInterval(() => {
        fetchLiveSystemMetrics(server)
      }, 15000)
      return () => {
        clearInterval(interval)
        metricsAbortRef.current?.abort()
        containersAbortRef.current?.abort()
      }
    } else if (active === 'Docker') {
      fetchLiveContainers(server)
      return () => {
        containersAbortRef.current?.abort()
      }
    } else if (active === 'Nginx') {
      fetchLiveNginxHosts(server)
      return () => {
        nginxAbortRef.current?.abort()
      }
    }
  }, [active, server?.id, server?.ip])

  // Checagem de solicitações pendentes de acesso (apenas autenticado como admin)
  useEffect(() => {
    if (!currentUser || !isAdminUser) {
      setPendingRequestsCount(0)
      return
    }

    const checkRequests = () => {
      const token = localStorage.getItem('cloudops_token') || sessionStorage.getItem('cloudops_token')
      if (!token) return
      fetch(getApiUrl('/api/admin/requests'))
        .then(res => res.json())
        .then(data => {
          if (data.success && Array.isArray(data.requests)) {
            const count = data.requests.filter((r: any) => r.status === 'pending').length
            setPendingRequestsCount(count)
          }
        })
        .catch(() => {})
    }
    checkRequests()
    const timer = setInterval(checkRequests, 10000)
    return () => clearInterval(timer)
  }, [currentUser, isAdminUser])

  return (
    <WorkspaceContext.Provider
      value={{
        active,
        setActive,
        sidebarOpen,
        setSidebarOpen,
        sidebarCollapsed,
        setSidebarCollapsed,
        currentUser,
        setCurrentUser,
        serverList,
        setServerList,
        server,
        setServer,
        ociCreds,
        setOciCreds,
        containers,
        setContainers,
        buckets,
        setBuckets,
        proxyHosts,
        setProxyHosts,
        refreshed,
        setRefreshed,
        serverMenu,
        setServerMenu,
        topbarServerMenu,
        setTopbarServerMenu,
        action,
        doAction,
        cloudShellOpen,
        setCloudShellOpen,
        connectModalOpen,
        setConnectModalOpen,
        cloudflareModalOpen,
        setCloudflareModalOpen,
        isDroppingCache,
        pendingRequestsCount,
        scraperData,
        scraperLoading,
        setScraperLoading,
        handleDropCaches,
        handleSwitchServer,
        handleDockerAction,
        fetchLiveContainers,
        fetchLiveSystemMetrics,
        fetchLiveNginxHosts,
        isMasterUser,
        isAdminUser
      }}
    >
      {children}
    </WorkspaceContext.Provider>
  )
}

export function useWorkspace() {
  const context = useContext(WorkspaceContext)
  if (!context) {
    throw new Error('useWorkspace must be used within a WorkspaceProvider')
  }
  return context
}
