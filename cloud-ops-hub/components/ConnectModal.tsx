'use client'

import { useState } from 'react'
import { Check, X, AlertCircle } from 'lucide-react'
import { getApiUrl } from '../lib/api'
import { Server as ServerType, ContainerItem, ProxyHost } from '../types'
import { isAdminOrMaster } from '../context/WorkspaceContext'
import {
  getActiveServerStorageKey,
  getContainersStorageKey,
  getProxiesStorageKey,
  getServersStorageKey,
  getSshKeyStorageKey,
} from '../lib/nodeCapabilities'

interface ConnectModalProps {
  isOpen: boolean
  onClose: () => void
  currentUser?: any
  serverList: ServerType[]
  setServerList: React.Dispatch<React.SetStateAction<ServerType[]>>
  setServer: React.Dispatch<React.SetStateAction<ServerType | null>>
  setContainers: React.Dispatch<React.SetStateAction<ContainerItem[]>>
  setProxyHosts: React.Dispatch<React.SetStateAction<ProxyHost[]>>
  doAction: (msg: string) => void
}

export function ConnectModal({
  isOpen,
  onClose,
  currentUser,
  serverList,
  setServerList,
  setServer,
  setContainers,
  setProxyHosts,
  doAction
}: ConnectModalProps) {
  const isMaster = isAdminOrMaster(currentUser)
  const [vmIp, setVmIp] = useState('')
  const [vmUser, setVmUser] = useState('ubuntu')
  const [vmPort, setVmPort] = useState('22')
  const [vmKey, setVmKey] = useState('')
  const [isConnecting, setIsConnecting] = useState(false)
  const [connectError, setConnectError] = useState('')

  if (!isOpen) return null

  const handleConnect = async () => {
    const cleanIp = vmIp.trim()
    const parsedPort = Number(vmPort) || 22
    const cleanUser = vmUser.trim() || 'ubuntu'
    if (!cleanIp || !vmKey.trim()) return

    setIsConnecting(true)
    setConnectError('')
    try {
      const res = await fetch(getApiUrl('/api/servers/connect'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ip: cleanIp, port: parsedPort, user: cleanUser, privateKey: vmKey })
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || data.success === false) {
        throw new Error(data.error || `Falha na conexão SSH (HTTP ${res.status})`)
      }

      const serverInfo = data.server || {}
      const isDefaultMicro = isMaster && cleanIp === '137.131.187.54'
      const isDefaultProd = isMaster && cleanIp === '137.131.185.243'
      const defaultName = isDefaultMicro
        ? 'cloudops-micro-02'
        : isDefaultProd
          ? 'instance-bytedata'
          : `vm-${cleanIp.replace(/[^a-zA-Z0-9]/g, '-')}`

      let resolvedId = isDefaultMicro
        ? 'oracle-micro-02'
        : isDefaultProd
          ? 'oracle-prod'
          : `srv-${Date.now()}`

      if (!isDefaultMicro && !isDefaultProd) {
        const saveRes = await fetch(getApiUrl('/api/user/servers'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: defaultName,
            ip: cleanIp,
            port: parsedPort,
            username: cleanUser,
            privateKey: vmKey,
            provider: 'VPS / Nuvem Própria'
          })
        })
        const saveData = await saveRes.json().catch(() => ({}))
        if (!saveRes.ok || saveData.success === false) {
          throw new Error(saveData.error || `Falha ao persistir servidor (HTTP ${saveRes.status})`)
        }
        if (saveData.server?.id || saveData.id) {
          resolvedId = saveData.server?.id || saveData.id
        }
      }

      const newServer: ServerType = {
        id: resolvedId,
        name: serverInfo.name || defaultName,
        ip: cleanIp,
        port: parsedPort,
        sshPort: parsedPort,
        user: cleanUser,
        sshUser: cleanUser,
        provider: isDefaultMicro || isDefaultProd ? 'oracle' : 'VPS / Nuvem Própria',
        region: serverInfo.region || (isDefaultMicro || isDefaultProd ? 'sa-saopaulo-1' : 'Custom SSH'),
        status: serverInfo.status || 'Healthy',
        type: serverInfo.type || (isDefaultMicro ? 'VM.Standard.E2.1.Micro' : 'Linux SSH'),
        cpu: serverInfo.cpu || '0',
        ram: serverInfo.ram || '0',
        ramUsed: serverInfo.ramUsed || '0',
        ramTotal: serverInfo.ramTotal || '956',
        cacheUsed: serverInfo.cacheUsed || '0',
        cachePct: serverInfo.cachePct || '0',
        disk: serverInfo.disk || '0',
        diskUsed: serverInfo.diskUsed || '0',
        diskTotal: serverInfo.diskTotal || '45',
        color: 'oracle'
      }

      const defaultProxies: ProxyHost[] = Array.isArray(data.proxies) ? data.proxies : []
      const newContainers: ContainerItem[] = Array.isArray(data.containers) ? data.containers : []

      const updatedList = [...serverList.filter(s => s.id !== newServer.id), newServer]
      setServerList(updatedList)
      setServer(newServer)
      setContainers(newContainers)
      setProxyHosts(defaultProxies)

      if (typeof window !== 'undefined') {
        const storageKey = getServersStorageKey(currentUser, isMaster)
        localStorage.setItem(storageKey, JSON.stringify(updatedList))
        localStorage.setItem(getActiveServerStorageKey(currentUser), newServer.id)
        localStorage.setItem(getContainersStorageKey(newServer), JSON.stringify(newContainers))
        localStorage.setItem(getProxiesStorageKey(newServer), JSON.stringify(defaultProxies))
        if (vmKey && (isDefaultMicro || isDefaultProd)) {
          localStorage.setItem(getSshKeyStorageKey(currentUser, isMaster), vmKey)
        }
      }

      onClose()
      setVmKey('')
      doAction(`VM ${cleanIp} conectada via SSH real com telemetria e containers ativos! 🎉`)
    } catch (err: any) {
      const msg = err?.message || 'Falha ao conectar via SSH.'
      setConnectError(msg)
      doAction(`Erro na conexão SSH: ${msg}`)
    } finally {
      setIsConnecting(false)
    }
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card" onClick={e => e.stopPropagation()} style={{ maxWidth: '520px' }}>
        <div className="modal-header">
          <div>
            <h2>Conectar Servidor Linux (SSH)</h2>
            <p>Informe os dados de acesso SSH para conectar sua VM Oracle ou AWS em tempo real.</p>
          </div>
          <button className="modal-close" onClick={onClose} aria-label="Fechar modal"><X size={18} /></button>
        </div>

        {connectError && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 12px', borderRadius: '6px', background: 'rgba(239, 68, 68, 0.1)', border: '1px solid rgba(239, 68, 68, 0.3)', color: '#fca5a5', fontSize: '11.5px', marginBottom: '12px' }}>
            <AlertCircle size={15} style={{ flexShrink: 0 }} />
            <span>{connectError}</span>
          </div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 140px), 1fr))', gap: '10px', marginBottom: '14px' }}>
          <div>
            <label style={{ display: 'block', fontSize: '10px', color: '#6f8387', marginBottom: '4px' }}>IP Público ou Host</label>
            <input 
              type="text" 
              placeholder="Ex: 137.131.185.243" 
              value={vmIp} 
              onChange={e => setVmIp(e.target.value)}
              style={{ width: '100%', height: '34px', background: '#080b0d', border: '1px solid #182326', borderRadius: '6px', padding: '0 10px', color: '#d9e2e1', fontSize: '11px', outline: 'none' }}
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '10px', color: '#6f8387', marginBottom: '4px' }}>Usuário</label>
            <input 
              type="text" 
              placeholder="ubuntu" 
              value={vmUser} 
              onChange={e => setVmUser(e.target.value)}
              style={{ width: '100%', height: '34px', background: '#080b0d', border: '1px solid #182326', borderRadius: '6px', padding: '0 10px', color: '#d9e2e1', fontSize: '11px', outline: 'none' }}
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '10px', color: '#6f8387', marginBottom: '4px' }}>Porta SSH</label>
            <input 
              type="text" 
              placeholder="22" 
              value={vmPort} 
              onChange={e => setVmPort(e.target.value)}
              style={{ width: '100%', height: '34px', background: '#080b0d', border: '1px solid #182326', borderRadius: '6px', padding: '0 10px', color: '#d9e2e1', fontSize: '11px', outline: 'none' }}
            />
          </div>
        </div>

        <div style={{ marginBottom: '14px' }}>
          <label style={{ display: 'block', fontSize: '10px', color: '#6f8387', marginBottom: '4px' }}>Chave Privada SSH (.key ou .pem)</label>
          <textarea 
            className="paste-textarea" 
            placeholder="Cole aqui a sua chave privada SSH (-----BEGIN OPENSSH PRIVATE KEY----- ou RSA)..." 
            value={vmKey} 
            onChange={e => setVmKey(e.target.value)}
            style={{ height: '140px' }}
          />
        </div>

        <div className="modal-actions">
          <button className="refresh-button" onClick={onClose}>Cancelar</button>
          <button 
            className="primary-button" 
            disabled={!vmIp || !vmKey || isConnecting}
            style={{ opacity: vmIp && vmKey && !isConnecting ? 1 : 0.5, cursor: vmIp && vmKey && !isConnecting ? 'pointer' : 'not-allowed' }}
            onClick={handleConnect}
          >
            <Check size={14} /> {isConnecting ? 'Conectando...' : 'Conectar Servidor'}
          </button>
        </div>
      </div>
    </div>
  )
}
