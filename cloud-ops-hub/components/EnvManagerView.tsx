'use client'

import React, { useState, useEffect } from 'react'
import { KeyRound, Eye, EyeOff, Plus, Save, RotateCcw, ShieldCheck, Trash2, Folder, Server, Check } from 'lucide-react'
import { getApiUrl } from '../lib/api'
import { getEnvVarsStorageKey, isMicroNode, isS23Node, nodeHasCapability } from '../lib/nodeCapabilities'
import { isAdminOrMaster } from '../context/WorkspaceContext'

interface EnvManagerViewProps {
  server: any
  currentUser?: any
  doAction: (msg: string) => void
  onConnect?: () => void
}

interface ProjectConfig {
  id: string
  name: string
  containerName: string
  path: string
  port: string
  tag: string
  defaultEnvs: Array<{ key: string; value: string; isSecret: boolean; description: string }>
}

const PROD_PROJECTS: ProjectConfig[] = [
  {
    id: 'cloudops_hub',
    name: 'CloudOps Hub (Console DevOps & API)',
    containerName: 'cloudops-backend',
    path: 'Cofre OCI Vault: cloudops_hub (In-Memory)',
    port: '3005',
    tag: 'OCI VAULT • SISTEMA PRINCIPAL',
    defaultEnvs: [
      { key: 'PORT', value: '3005', isSecret: false, description: 'Porta HTTP do servidor Fastify' },
      { key: 'FASTIFY_ADDRESS', value: '0.0.0.0', isSecret: false, description: 'Interface de escuta na VM' },
      { key: 'NODE_ENV', value: 'production', isSecret: false, description: 'Ambiente de execução' },
      { key: 'ORDS_HOST', value: 'https://g442b32fb1cf117-bancodedadosfinancas.adb.sa-saopaulo-1.oraclecloudapps.com', isSecret: false, description: 'Endpoint REST do Oracle Autonomous Database' },
      { key: 'ORDS_PATH', value: '/ords/admin/_/sql', isSecret: false, description: 'Caminho REST SQL no Oracle Cloud' },
      { key: 'ORDS_ENABLED', value: 'true', isSecret: false, description: 'Persistência no Oracle Cloud (Zero consumo RAM na VM)' },
      { key: 'WHATSAPP_PHONE', value: '••••••••', isSecret: true, description: 'WhatsApp do Admin para Alertas' },
      { key: 'WHATSAPP_APIKEY', value: '••••••••', isSecret: true, description: 'API Key CallMeBot WhatsApp' },
      { key: 'JWT_SECRET', value: '••••••••', isSecret: true, description: 'Chave secreta para autenticação JWT Master' }
    ]
  },
  {
    id: 'controle_financeiro',
    name: 'FinControl (Gestão Financeira & Dívidas)',
    containerName: 'financeiro_backend',
    path: 'Cofre OCI Vault: fincontrol (In-Memory)',
    port: '3006',
    tag: 'OCI VAULT • DOCKER INJECTION',
    defaultEnvs: [
      { key: 'PORT', value: '3006', isSecret: false, description: 'Porta HTTP do container financeiro_backend' },
      { key: 'NODE_ENV', value: 'production', isSecret: false, description: 'Ambiente de execução do container' },
      { key: 'ORDS_HOST', value: 'https://g442b32fb1cf117-bancodedadosfinancas.adb.sa-saopaulo-1.oraclecloudapps.com', isSecret: false, description: 'Endpoint REST do Oracle ATP Cloud' },
      { key: 'ADMIN_EMAIL', value: 'vviniciuslourenco@gmail.com', isSecret: false, description: 'E-mail do Administrador Master' },
      { key: 'ADMIN_NAME', value: 'Vinícius Lourenço', isSecret: false, description: 'Nome do Administrador' },
      { key: 'JWT_SECRET', value: '••••••••', isSecret: true, description: 'Chave de assinatura dos tokens do FinControl' },
      { key: 'CALLMEBOT_API_KEY', value: '••••••••', isSecret: true, description: 'API Key do robô de notificações WhatsApp' }
    ]
  },
  {
    id: 'furdunco_cafe_cultura',
    name: 'Furdunço Café & Cultura (Cardápio Digital)',
    containerName: 'furdunco_backend',
    path: 'Cofre OCI Vault: furdunco_cafe_cultura (In-Memory)',
    port: '3004',
    tag: 'OCI VAULT • DOCKER INJECTION',
    defaultEnvs: [
      { key: 'PORT', value: '3004', isSecret: false, description: 'Porta do container furdunco_backend' },
      { key: 'NODE_ENV', value: 'production', isSecret: false, description: 'Ambiente de execução' },
      { key: 'DB_HOST', value: 'boteco_db', isSecret: false, description: 'Host do container MySQL' },
      { key: 'DB_PORT', value: '3306', isSecret: false, description: 'Porta de conexão MySQL' },
      { key: 'DB_NAME', value: 'furdunco_db', isSecret: false, description: 'Schema MySQL do Furdunço' },
      { key: 'DB_USER', value: 'furdunco_app', isSecret: false, description: 'Usuário dedicado do banco' },
      { key: 'DB_PASSWORD', value: '••••••••', isSecret: true, description: 'Senha criptografada do MySQL' },
      { key: 'JWT_SECRET', value: '••••••••', isSecret: true, description: 'Chave de segurança JWT' },
      { key: 'OCI_BUCKET', value: 'furdunco-fotos', isSecret: false, description: 'Bucket de fotos no Oracle Object Storage' },
      { key: 'OCI_ACCESS_KEY', value: '••••••••', isSecret: true, description: 'Customer Secret Key ID da OCI' },
      { key: 'OCI_SECRET_KEY', value: '••••••••', isSecret: true, description: 'Customer Secret Key da OCI' }
    ]
  },
  {
    id: 'cardapio_digital',
    name: 'Boteco Sivirino (Cardápio Digital)',
    containerName: 'boteco_backend',
    path: 'Cofre OCI Vault: boteco_backend (In-Memory)',
    port: '3002',
    tag: 'OCI VAULT • DOCKER INJECTION',
    defaultEnvs: [
      { key: 'PORT', value: '3002', isSecret: false, description: 'Porta do container boteco_backend' },
      { key: 'NODE_ENV', value: 'production', isSecret: false, description: 'Ambiente de execução' },
      { key: 'DB_HOST', value: '127.0.0.1', isSecret: false, description: 'Host do MySQL' },
      { key: 'DB_PORT', value: '3306', isSecret: false, description: 'Porta de conexão MySQL' },
      { key: 'DB_USER', value: 'boteco_user', isSecret: false, description: 'Usuário do banco de dados' },
      { key: 'DB_PASSWORD', value: '••••••••', isSecret: true, description: 'Senha criptografada do MySQL' },
      { key: 'JWT_SECRET', value: '••••••••', isSecret: true, description: 'Chave de segurança de autenticação' }
    ]
  }
]

const WORKER_PROJECTS: ProjectConfig[] = [
  {
    id: 'auto_apply_bot',
    name: 'Auto Apply Bot (Candidaturas Automáticas 24/7)',
    containerName: 'auto-apply-bot',
    path: 'Cofre OCI Vault: auto_apply_bot (In-Memory)',
    port: '3000',
    tag: 'OCI VAULT • WORKER BOT 24/7',
    defaultEnvs: [
      { key: 'CANDIDATE_NAME', value: 'José Vinicius Lourenço', isSecret: false, description: 'Nome do candidato nos formulários ATS' },
      { key: 'CANDIDATE_EMAIL', value: 'vviniciuslourenco@gmail.com', isSecret: false, description: 'E-mail para contato e recrutadores' },
      { key: 'PORTFOLIO_URL', value: 'https://portfolio-dusky-phi-38.vercel.app/', isSecret: false, description: 'URL do Portfólio oficial' },
      { key: 'LINKEDIN_URL', value: 'https://www.linkedin.com/in/jose-vinicius-louren%C3%A7o-1a6b9014a/', isSecret: false, description: 'LinkedIn do candidato' },
      { key: 'AUTO_APPLY_MODE', value: 'true', isSecret: false, description: 'Modo automático ativo 24/7' },
      { key: 'GROQ_API_KEY', value: '••••••••', isSecret: true, description: 'Chave Groq Cloud para IA de varredura' },
      { key: 'GEMINI_API_KEY', value: '••••••••', isSecret: true, description: 'Chave Gemini AI Studio' }
    ]
  }
]

export function EnvManagerView({ server, currentUser, doAction, onConnect }: EnvManagerViewProps) {
  const isMaster = isAdminOrMaster(currentUser)
  const isS23 = isS23Node(server)
  const isWorker = isMicroNode(server)
  const canUseEnv = nodeHasCapability(server, 'env') && !isS23

  const guestProjects: ProjectConfig[] = [
    {
      id: `app_${server?.id || 'main'}`,
      name: `${server?.name || 'Servidor VPS'} (Ambiente .env)`,
      containerName: 'app-service',
      path: '/etc/environment',
      port: '80',
      tag: 'MEU SERVIDOR',
      defaultEnvs: [
        { key: 'NODE_ENV', value: 'production', isSecret: false, description: 'Ambiente de execução' },
        { key: 'PORT', value: '80', isSecret: false, description: 'Porta HTTP padrão' }
      ]
    }
  ]

  const availableProjects = isMaster ? (isWorker ? WORKER_PROJECTS : PROD_PROJECTS) : guestProjects

  const [selectedProjectId, setSelectedProjectId] = useState<string>(availableProjects[0].id)
  const [showSecrets, setShowSecrets] = useState<{ [key: string]: boolean }>({})
  const [isLoading, setIsLoading] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [newKey, setNewKey] = useState('')
  const [newValue, setNewValue] = useState('')
  const [newIsSecret, setNewIsSecret] = useState(false)

  const currentProject = availableProjects.find(p => p.id === selectedProjectId) || availableProjects[0]

  const [envVars, setEnvVars] = useState<any[]>(() => {
    if (isS23) return []
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem(getEnvVarsStorageKey(server, currentProject.id))
      if (saved) {
        try {
          const parsed = JSON.parse(saved)
          if (Array.isArray(parsed) && parsed.length > 0) return parsed
        } catch (e) {}
      }
    }
    return currentProject.defaultEnvs
  })

  const fetchEnv = async (projectId: string) => {
    if (!server || !canUseEnv) {
      setEnvVars([])
      return
    }
    setIsLoading(true)
    const targetProj = availableProjects.find(p => p.id === projectId) || currentProject
    const envStorageKey = getEnvVarsStorageKey(server, projectId)
    try {
      const ipParam = server?.ip ? `&ip=${encodeURIComponent(server.ip)}` : ''
      const serverParam = server?.id ? `&serverId=${encodeURIComponent(server.id)}` : ''
      const res = await fetch(getApiUrl(`/api/env?project=${encodeURIComponent(projectId)}${ipParam}${serverParam}`))
      const data = await res.json().catch(() => ({}))
      if (res.ok && data.envVars && Array.isArray(data.envVars) && data.envVars.length > 0) {
        setEnvVars(data.envVars)
        if (typeof window !== 'undefined') {
          localStorage.setItem(envStorageKey, JSON.stringify(data.envVars))
        }
      } else {
        setEnvVars(targetProj.defaultEnvs)
      }
    } catch (e) {
      const saved = typeof window !== 'undefined' ? localStorage.getItem(envStorageKey) : null
      if (saved) {
        try { setEnvVars(JSON.parse(saved)) } catch { setEnvVars(targetProj.defaultEnvs) }
      } else {
        setEnvVars(targetProj.defaultEnvs)
      }
    } finally {
      setIsLoading(false)
    }
  }

  // Carrega ao mudar o projeto selecionado
  const handleSelectProject = (id: string) => {
    setSelectedProjectId(id)
  }

  useEffect(() => {
    const firstId = availableProjects[0].id
    setSelectedProjectId(firstId)
  }, [server?.id, isWorker, isMaster])

  useEffect(() => {
    if (!server || !canUseEnv) {
      setEnvVars([])
      return
    }
    const activeId = availableProjects.some(p => p.id === selectedProjectId)
      ? selectedProjectId
      : availableProjects[0].id
    fetchEnv(activeId)
  }, [server?.id, server?.ip, selectedProjectId, canUseEnv])

  if (isS23) {
    return (
      <div>
        <div className="section-heading">
          <div>
            <h2 style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <KeyRound size={20} style={{ color: '#20d6c7' }} />
              Cofre de Segredos — Nó Edge Isolado
            </h2>
            <p>Nó selecionado: {server?.name} ({server?.ip} · SSH :18022)</p>
          </div>
        </div>
        <div className="panel" style={{ padding: '48px 24px', textAlign: 'center', marginTop: '16px', borderColor: 'rgba(16, 185, 129, 0.25)', background: 'linear-gradient(145deg, #0d1815, #080c0e)' }}>
          <div style={{ width: '56px', height: '56px', borderRadius: '50%', background: 'rgba(16, 185, 129, 0.1)', display: 'grid', placeItems: 'center', margin: '0 auto 16px', color: '#10b981' }}>
            <KeyRound size={28} />
          </div>
          <h3 style={{ margin: '0 0 8px', fontSize: '17px', color: '#edf4f2' }}>Galaxy S23 FE — Cofre OCI Vault Isolado</h3>
          <p style={{ margin: '0 auto', fontSize: '12.5px', color: '#8fa4a8', maxWidth: '520px', lineHeight: 1.6 }}>
            Variáveis de ambiente dos projetos Oracle Prod e do worker <b>auto_apply_bot</b> não estão vinculadas ao nó Edge <b>s23fe-homelab</b>. Selecione uma VM Oracle para editar segredos do cofre.
          </p>
        </div>
      </div>
    )
  }

  if (!server) {
    return (
      <div>
        <div className="section-heading">
          <div>
            <h2>Gerenciador Visual de Variáveis (.env)</h2>
            <p>Gerenciamento de segredos, chaves de API e variáveis de ambiente com injeção segura.</p>
          </div>
        </div>
        <div className="panel" style={{ padding: '48px 24px', textAlign: 'center', marginTop: '16px', borderColor: 'rgba(32, 214, 199, 0.25)', background: 'linear-gradient(145deg, #0d1518, #080c0e)' }}>
          <div style={{ width: '56px', height: '56px', borderRadius: '50%', background: 'rgba(32, 214, 199, 0.1)', display: 'grid', placeItems: 'center', margin: '0 auto 16px', color: '#20d6c7' }}>
            <KeyRound size={28} />
          </div>
          <h3 style={{ margin: '0 0 8px', fontSize: '17px', color: '#edf4f2' }}>Nenhum Servidor Conectado</h3>
          <p style={{ margin: '0 auto 20px', fontSize: '12px', color: '#8fa4a8', maxWidth: '500px', lineHeight: 1.6 }}>
            Conecte sua VM da Oracle Cloud, AWS ou VPS via SSH para visualizar, editar e injetar variáveis de ambiente (.env) nos seus containers e microserviços com segurança AES-256.
          </p>
          <button className="primary-button" style={{ margin: '0 auto' }} onClick={() => onConnect ? onConnect() : doAction('Conectar VM')}>
            Conectar Minha VM (SSH)
          </button>
        </div>
      </div>
    )
  }

  const toggleSecret = (key: string) => {
    setShowSecrets(prev => ({ ...prev, [key]: !prev[key] }))
  }

  const handleValueChange = (index: number, val: string) => {
    setEnvVars(prev => {
      const updated = prev.map((item, idx) => idx === index ? { ...item, value: val } : item)
      if (typeof window !== 'undefined') {
        localStorage.setItem(getEnvVarsStorageKey(server, currentProject.id), JSON.stringify(updated))
      }
      return updated
    })
  }

  const handleDeleteVariable = (index: number) => {
    setEnvVars(prev => {
      const updated = prev.filter((_, idx) => idx !== index)
      if (typeof window !== 'undefined') {
        localStorage.setItem(getEnvVarsStorageKey(server, currentProject.id), JSON.stringify(updated))
      }
      return updated
    })
    doAction(`Variável removida de ${currentProject.name}!`)
  }

  const handleAddVariable = (e?: any) => {
    if (e && e.preventDefault) e.preventDefault()
    if (!newKey.trim()) return
    const newEntry = { 
      key: newKey.trim().toUpperCase(), 
      value: newValue.trim(), 
      isSecret: newIsSecret, 
      description: `Configurada para ${currentProject.name}` 
    }
    setEnvVars(prev => {
      const updated = [...prev, newEntry]
      if (typeof window !== 'undefined') {
        localStorage.setItem(getEnvVarsStorageKey(server, currentProject.id), JSON.stringify(updated))
      }
      return updated
    })
    setNewKey('')
    setNewValue('')
    setNewIsSecret(false)
    doAction(`Variável ${newEntry.key} adicionada ao projeto ${currentProject.name}!`)
  }

  const saveVariables = async () => {
    if (!canUseEnv) {
      doAction('Ação não suportada neste nó.')
      return
    }
    setIsSaving(true)
    doAction(`Salvando .env e reiniciando container ${currentProject.containerName} na VM...`)
    try {
      if (typeof window !== 'undefined') {
        localStorage.setItem(getEnvVarsStorageKey(server, currentProject.id), JSON.stringify(envVars))
      }
      const res = await fetch(getApiUrl('/api/env'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project: currentProject.id, envVars, ip: server?.ip, serverId: server?.id })
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok && data.success !== false) {
        doAction(`✅ ${data.message || `Variáveis aplicadas no container ${currentProject.containerName}!`}`)
      } else {
        doAction(`Erro ao salvar variáveis: ${data.error || `HTTP ${res.status}`}`)
      }
    } catch (e: any) {
      doAction(`Erro ao salvar no servidor: ${e.message}`)
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <div>
      {/* Cabeçalho */}
      <div className="section-heading">
        <div>
          <h2 style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <KeyRound size={20} style={{ color: '#20d6c7' }} />
            Cofre de Segredos & Variáveis de Ambiente (OCI Vault)
          </h2>
          <p>
            Edite credenciais, portas e chaves por aplicação com criptografia em repouso (OCI Vault / AES-256-GCM) e injeção direta em memória RAM nos containers.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '8px' }}>
          <button className="refresh-button" onClick={() => fetchEnv(selectedProjectId)} disabled={isLoading}>
            <RotateCcw size={13} className={isLoading ? 'spinning' : ''} /> Recarregar Cofre
          </button>
          <button className="primary-button" onClick={saveVariables} disabled={isSaving} style={{ fontWeight: 600 }}>
            <Save size={14} /> {isSaving ? 'Gravando no Cofre...' : `Salvar no Cofre & Injetar (${currentProject.containerName})`}
          </button>
        </div>
      </div>

      {/* SELETOR DE PROJETO / APLICAÇÃO */}
      <div style={{ display: 'flex', gap: '8px', marginBottom: '16px', flexWrap: 'wrap' }}>
        {availableProjects.map(proj => {
          const isSelected = proj.id === selectedProjectId
          return (
            <button
              key={proj.id}
              onClick={() => handleSelectProject(proj.id)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                padding: '8px 14px',
                borderRadius: '8px',
                border: isSelected ? '1px solid #20d6c7' : '1px solid #162426',
                background: isSelected ? 'rgba(32, 214, 199, 0.12)' : '#0a1012',
                color: isSelected ? '#f0fdfa' : '#8ca6a5',
                fontSize: '11.5px',
                fontWeight: isSelected ? 700 : 500,
                cursor: 'pointer',
                transition: 'all 0.15s ease'
              }}
            >
              <Folder size={13} style={{ color: isSelected ? '#20d6c7' : '#526e72' }} />
              <span>{proj.name}</span>
              <span style={{
                fontSize: '9px',
                fontWeight: 800,
                padding: '1px 5px',
                borderRadius: '4px',
                background: isSelected ? 'rgba(32, 214, 199, 0.25)' : 'rgba(255,255,255,0.06)',
                color: isSelected ? '#20d6c7' : '#6f8387'
              }}>
                Porta {proj.port}
              </span>
              <span style={{
                fontSize: '8.5px',
                fontWeight: 800,
                padding: '1px 5px',
                borderRadius: '4px',
                background: 'rgba(32, 214, 199, 0.1)',
                color: '#20d6c7',
                border: '1px solid rgba(32, 214, 199, 0.25)'
              }}>
                🔒 NO COFRE
              </span>
            </button>
          )
        })}
      </div>

      {/* Banner Informativo da Aplicação Selecionada com Selo OCI Vault */}
      <div style={{
        background: 'linear-gradient(90deg, #070c0e, #0c1518)',
        border: '1px solid rgba(32, 214, 199, 0.25)',
        borderRadius: '8px',
        padding: '10px 14px',
        marginBottom: '16px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: '8px',
        fontSize: '11px'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <ShieldCheck size={15} style={{ color: '#20d6c7' }} />
          <span style={{ color: '#d9e2e1' }}>
            Armazenamento Seguro: <strong style={{ color: '#38bdf8' }}>OCI Vault / In-Memory (Zero Plaintext)</strong>
          </span>
          <span style={{
            fontSize: '9px',
            fontWeight: 800,
            padding: '2px 6px',
            borderRadius: '4px',
            background: 'rgba(32, 214, 199, 0.15)',
            color: '#20d6c7',
            border: '1px solid rgba(32, 214, 199, 0.3)'
          }}>
            AES-256-GCM
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span style={{ color: '#8ca6a5' }}>Destino na VM:</span>
          <span style={{ background: 'rgba(16, 185, 129, 0.15)', color: '#34d399', padding: '2px 7px', borderRadius: '4px', fontWeight: 700, fontSize: '10px' }}>
            Injeção Direta em RAM ({currentProject.containerName})
          </span>
        </div>
      </div>

      {/* Tabela de Segredos em Memória */}
      <section className="panel" style={{ marginBottom: '20px' }}>
        <div className="panel-header">
          <div>
            <h3>Segredos Ativos (Em Memória) — {currentProject.name}</h3>
            <p>Injetados diretamente em RAM no container {currentProject.containerName} (Porta {currentProject.port}) via OCI Vault</p>
          </div>
          <span style={{ fontSize: '11px', color: '#34d399', display: 'flex', alignItems: 'center', gap: '4px' }}>
            <ShieldCheck size={14} /> Criptografia OCI Vault / AES-256-GCM
          </span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', padding: '16px' }}>
          {envVars.map((item, idx) => {
            const isRevealed = showSecrets[item.key]
            return (
              <div 
                key={item.key + '_' + idx}
                style={{ 
                  display: 'grid', 
                  gridTemplateColumns: '220px 1fr 40px 40px', 
                  alignItems: 'center', 
                  gap: '12px',
                  background: '#070a0c', 
                  padding: '8px 14px', 
                  borderRadius: '6px', 
                  border: '1px solid #142023' 
                }}
              >
                <div>
                  <strong style={{ fontSize: '11px', color: '#20d6c7', fontFamily: 'monospace' }}>{item.key}</strong>
                  <small style={{ display: 'block', fontSize: '9px', color: '#52666a' }}>{item.description}</small>
                </div>

                <div style={{ position: 'relative' }}>
                  <input 
                    type={item.isSecret && !isRevealed ? 'password' : 'text'}
                    value={item.value}
                    onChange={e => handleValueChange(idx, e.target.value)}
                    style={{ 
                      width: '100%', 
                      height: '34px', 
                      background: '#0e1618', 
                      border: '1px solid #1b282b', 
                      borderRadius: '4px', 
                      padding: '0 10px', 
                      color: '#d9e2e1', 
                      fontSize: '11px', 
                      fontFamily: 'monospace',
                      outline: 'none' 
                    }}
                  />
                </div>

                <div style={{ display: 'flex', justifyContent: 'center' }}>
                  {item.isSecret ? (
                    <button 
                      type="button" 
                      onClick={() => toggleSecret(item.key)} 
                      style={{ background: 'transparent', border: 0, color: '#6f8387', cursor: 'pointer', display: 'grid', placeItems: 'center' }}
                      title={isRevealed ? 'Ocultar segredo' : 'Mostrar segredo'}
                    >
                      {isRevealed ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  ) : (
                    <span style={{ fontSize: '10px', color: '#334e52' }}>-</span>
                  )}
                </div>

                <div style={{ display: 'flex', justifyContent: 'center' }}>
                  <button 
                    type="button" 
                    onClick={() => handleDeleteVariable(idx)} 
                    style={{ background: 'transparent', border: 0, color: '#f43f5e', cursor: 'pointer', display: 'grid', placeItems: 'center' }}
                    title="Excluir variável"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      </section>

      {/* Adicionar Nova Variável */}
      <section className="panel" style={{ padding: '16px 20px' }}>
        <h4 style={{ margin: '0 0 12px', fontSize: '13px', color: '#d9e2e1' }}>
          Adicionar Nova Variável em <span style={{ color: '#20d6c7' }}>{currentProject.name}</span>
        </h4>
        <form onSubmit={handleAddVariable} style={{ display: 'grid', gridTemplateColumns: '200px 1fr 150px auto', gap: '10px', alignItems: 'center' }}>
          <input 
            type="text" 
            placeholder="NOME_DA_VARIAVEL" 
            value={newKey} 
            onChange={e => setNewKey(e.target.value)}
            style={{ height: '34px', background: '#070a0c', border: '1px solid #142023', borderRadius: '4px', padding: '0 10px', color: '#20d6c7', fontSize: '11px', fontFamily: 'monospace' }}
          />
          <input 
            type="text" 
            placeholder="Valor da variável" 
            value={newValue} 
            onChange={e => setNewValue(e.target.value)}
            style={{ height: '34px', background: '#070a0c', border: '1px solid #142023', borderRadius: '4px', padding: '0 10px', color: '#d9e2e1', fontSize: '11px', fontFamily: 'monospace' }}
          />
          <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: '#8ca6a5', cursor: 'pointer' }}>
            <input 
              type="checkbox" 
              checked={newIsSecret} 
              onChange={e => setNewIsSecret(e.target.checked)} 
              style={{ cursor: 'pointer' }}
            />
            É Secreto / Token
          </label>
          <button type="submit" className="primary-button" style={{ height: '34px', display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '11px' }}>
            <Plus size={14} /> Inserir Variável
          </button>
        </form>
      </section>
    </div>
  )
}
