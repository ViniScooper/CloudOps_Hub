'use client'

import React, { useState, useEffect } from 'react'
import { 
  Rocket, GitBranch, Check, RefreshCw, Terminal, GitPullRequest, 
  GitMerge, ShieldCheck, ArrowRight, RotateCcw, History, AlertTriangle, Clock, Sparkles, FolderPlus, Plus
} from 'lucide-react'
import { GitSetupModal } from './GitSetupModal'
import { CloneRepoModal } from './CloneRepoModal'
import { VercelIcon } from './VercelDeploymentsView'
import { getApiUrl } from '../lib/api'
import { isMicroNode, isOracleProdNode, isS23Node, nodeHasCapability } from '../lib/nodeCapabilities'
import { isAdminOrMaster } from '../context/WorkspaceContext'

interface DeployViewProps {
  server: any
  currentUser?: any
  doAction: (msg: string) => void
}

interface DeployRecord {
  id: string
  timestamp: string
  project: string
  type: 'DEPLOY' | 'ROLLBACK'
  branch: string
  commitHash: string
  commitMessage: string
  author: string
  duration: string
  status: 'Sucesso' | 'Falha'
}

export function DeployView({ server, currentUser, doAction }: DeployViewProps) {
  const isMaster = isAdminOrMaster(currentUser)
  const isS23 = isS23Node(server)
  const isMicro = isMicroNode(server)
  const canDeploy = nodeHasCapability(server, 'deploy')
  const [isDeploying, setIsDeploying] = useState(false)
  const [isMerging, setIsMerging] = useState(false)
  const [isRollingBack, setIsRollingBack] = useState(false)
  const [gitSetupOpen, setGitSetupOpen] = useState(false)
  const [cloneRepoOpen, setCloneRepoOpen] = useState(false)
  const [customProjects, setCustomProjects] = useState<any[]>([])
  const [deployLogs, setDeployLogs] = useState<string[]>([])
  const [selectedBranch, setSelectedBranch] = useState('main')
  const [mergeSourceBranch, setMergeSourceBranch] = useState('develop')
  const [githubToken, setGithubToken] = useState('')
  const [showTokenInput, setShowTokenInput] = useState(false)
  const [lastDeployTime, setLastDeployTime] = useState('Hoje, 11:45 (v2.4.0)')
  const [history, setHistory] = useState<DeployRecord[]>([])
  const [isDeployingVercel, setIsDeployingVercel] = useState<{ [key: string]: boolean }>({})

  const fetchHistory = async () => {
    if (isS23) return
    try {
      const res = await fetch(getApiUrl('/api/deploy/history'))
      const data = await res.json().catch(() => ({}))
      if (res.ok && data.history) {
        setHistory(data.history)
      }
    } catch {
      // Fallback gracioso caso backend não responda imediatamente
    }
  }

  useEffect(() => {
    if (!isS23) {
      fetchHistory()
    }
  }, [server?.id, isS23])

  const triggerDeploy = async (project: string) => {
    if (!canDeploy) {
      doAction('Deploy CI/CD não suportado neste nó.')
      return
    }
    setIsDeploying(true)
    const targetIp = server?.ip || 'Servidor'
    setDeployLogs([`[${new Date().toLocaleTimeString('pt-BR')}] Conectando à VM via SSH (${targetIp})...`])

    try {
      const res = await fetch(getApiUrl('/api/deploy'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project, branch: selectedBranch, serverId: server?.id })
      })

      const data = await res.json().catch(() => ({}))
      if (data.logs) {
        setDeployLogs(data.logs)
      }
      if (data.history) {
        setHistory(data.history)
      }
      if (!res.ok || data.success === false) {
        const errMsg = data.error || `Erro HTTP ${res.status} no deploy`
        setDeployLogs(prev => [...prev, `❌ Erro no deploy: ${errMsg}`])
        doAction(`Falha ao executar deploy: ${errMsg}`)
        return
      }
      setLastDeployTime(`Agora mesmo (${data.commitHash || selectedBranch})`)
      doAction(`Deploy de ${project} concluído na VM! Notificação enviada ao WhatsApp 📲`)
    } catch (err: any) {
      setDeployLogs(prev => [...prev, `❌ Erro no deploy: ${err.message}`])
      doAction('Falha ao executar deploy na VM')
    } finally {
      setIsDeploying(false)
      fetchHistory()
    }
  }

  const triggerRollback = async (project: string) => {
    if (!canDeploy) {
      doAction('Rollback não suportado neste nó.')
      return
    }
    if (!window.confirm('⚠️ Tem certeza que deseja desfazer o último deploy e voltar para a versão estável anterior na VM?')) {
      return
    }

    setIsRollingBack(true)
    doAction(`Acionando Rollback de emergência para ${project}...`)
    setDeployLogs([`[${new Date().toLocaleTimeString('pt-BR')}] ⏪ Rollback acionado. Conectando à VM para reverter commit...`])

    try {
      const res = await fetch(getApiUrl('/api/deploy/rollback'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project, serverId: server?.id })
      })

      const data = await res.json().catch(() => ({}))
      if (data.logs) {
        setDeployLogs(data.logs)
      }
      if (data.history) {
        setHistory(data.history)
      }
      if (!res.ok || data.success === false) {
        const errMsg = data.error || `Erro HTTP ${res.status} no rollback`
        setDeployLogs(prev => [...prev, `❌ Erro no rollback: ${errMsg}`])
        doAction(`Falha ao executar rollback: ${errMsg}`)
        return
      }
      setLastDeployTime(`Restaurado (${data.commitHash || 'estável'})`)
      doAction(`Rollback concluído! Versão anterior no ar no restaurante 🛡️`)
    } catch (err: any) {
      setDeployLogs(prev => [...prev, `❌ Erro no rollback: ${err.message}`])
      doAction('Falha ao executar rollback')
    } finally {
      setIsRollingBack(false)
      fetchHistory()
    }
  }

  const triggerVercelDeploy = async (project: string) => {
    if (!canDeploy) {
      doAction('Deploy Vercel não suportado neste nó.')
      return
    }
    setIsDeployingVercel(prev => ({ ...prev, [project]: true }))
    doAction(`Disparando deploy de frontend para ${project} na Vercel Edge... ⚡`)
    setDeployLogs(prev => [
      `[${new Date().toLocaleTimeString('pt-BR')}] 🌐 Disparando deploy de frontend (${project}) na Vercel Edge...`,
      ...prev
    ])

    try {
      const res = await fetch(getApiUrl('/api/deploy/vercel'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project, serverId: server?.id })
      })

      const data = await res.json().catch(() => ({}))
      if (data.logs) {
        setDeployLogs(prev => [...data.logs, ...prev])
      }
      if (data.history) {
        setHistory(data.history)
      }
      if (res.ok && data.success) {
        doAction(`Deploy de Frontend (${project}) concluído com sucesso na Vercel! 🌐⚡`)
        setLastDeployTime(`Agora mesmo (Vercel Edge)`)
      } else {
        doAction(`Erro no deploy Vercel: ${data.error || `HTTP ${res.status}`}`)
      }
    } catch (err: any) {
      setDeployLogs(prev => [`❌ Erro no deploy Vercel: ${err.message}`, ...prev])
      doAction(`Falha ao conectar com Vercel: ${err.message}`)
    } finally {
      setIsDeployingVercel(prev => ({ ...prev, [project]: false }))
      fetchHistory()
    }
  }

  const triggerPullRequestAndMerge = async () => {
    if (!canDeploy) {
      doAction('GitFlow PR & Merge não suportado neste nó.')
      return
    }
    setIsMerging(true)
    doAction(`Iniciando Pull Request & Merge de ${mergeSourceBranch} para main...`)
    setDeployLogs([`[${new Date().toLocaleTimeString('pt-BR')}] Iniciando integração de branches (${mergeSourceBranch} ➔ main)...`])

    try {
      const res = await fetch(getApiUrl('/api/github/pull-request-merge'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceBranch: mergeSourceBranch,
          targetBranch: 'main',
          token: githubToken || undefined,
          serverId: server?.id
        })
      })

      const data = await res.json().catch(() => ({}))

      if (data.logs) {
        setDeployLogs(data.logs)
      }

      if (res.ok && data.success) {
        doAction(`Integração concluída! Branch ${mergeSourceBranch} mesclada na main com sucesso.`)
        setSelectedBranch('main')
      } else {
        setDeployLogs(prev => [...prev, `❌ Erro: ${data.error || `HTTP ${res.status}`}`])
        doAction('Erro ao realizar merge das branches')
      }
    } catch (err: any) {
      setDeployLogs(prev => [...prev, `❌ Falha na requisição: ${err.message}`])
      doAction('Falha ao conectar com o backend de automação')
    } finally {
      setIsMerging(false)
    }
  }

  if (isS23) {
    return (
      <div>
        <div className="section-heading">
          <div>
            <h2 style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Rocket size={20} style={{ color: '#20d6c7' }} />
              Deploy Contínuo — Nó Edge Isolado
            </h2>
            <p>Nó selecionado: {server?.name} ({server?.ip} · SSH :18022)</p>
          </div>
        </div>
        <div className="panel" style={{ padding: '48px 24px', textAlign: 'center', borderColor: 'rgba(16, 185, 129, 0.25)', background: 'linear-gradient(145deg, #0d1815, #080c0e)' }}>
          <div style={{ width: '56px', height: '56px', borderRadius: '50%', background: 'rgba(16, 185, 129, 0.1)', display: 'grid', placeItems: 'center', margin: '0 auto 16px', color: '#10b981' }}>
            <Rocket size={28} />
          </div>
          <h3 style={{ margin: '0 0 8px', fontSize: '18px', color: '#edf4f2' }}>Galaxy S23 FE — Sem Pipelines Oracle Prod</h3>
          <p style={{ margin: '0 auto', fontSize: '13px', color: '#8fa4a8', maxWidth: '520px', lineHeight: 1.6 }}>
            O nó Edge <b>s23fe-homelab</b> é isolado do pipeline CI/CD e dos containers da Oracle Prod. Utilize a aba <b>Terminal</b> para executar scripts diretamente no Ubuntu ARM64 via túnel reverso.
          </p>
        </div>
      </div>
    )
  }

  return (
    <div>
      <div className="section-heading">
        <div>
          <h2 style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Rocket size={20} style={{ color: '#20d6c7' }} />
            Deploy Contínuo 1-Click via SSH & Auditoria
          </h2>
          <p>
            Integração contínua real conectada à sua VM na Oracle Cloud, com rollback de emergência e histórico auditável.
          </p>
        </div>
        {server ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 12px', background: 'rgba(32, 214, 199, 0.08)', border: '1px solid rgba(32, 214, 199, 0.25)', borderRadius: '6px', fontSize: '11px', color: '#20d6c7' }}>
            <span className="live-dot" />
            <span>Alvo SSH: <b>{server.name}</b> ({server.ip})</span>
          </div>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 12px', background: 'rgba(244, 185, 66, 0.08)', border: '1px solid rgba(244, 185, 66, 0.25)', borderRadius: '6px', fontSize: '11px', color: '#f4b942' }}>
            <span>⚠️ Nenhuma VM conectada</span>
          </div>
        )}
      </div>

      {/* Seção 1: Automação de Pull Request & Merge */}
      {canDeploy && (
      <div className="panel" style={{ padding: '20px', marginBottom: '20px', borderColor: '#1b3236', background: 'linear-gradient(180deg, #0a1114 0%, #0d1619 100%)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px', marginBottom: '14px' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
              <GitPullRequest size={16} style={{ color: '#20d6c7' }} />
              <h3 style={{ margin: 0, fontSize: '15px', color: '#d9e2e1' }}>Automação de Pull Request & Merge (GitFlow)</h3>
              <span className="status-text emerald" style={{ fontSize: '10px' }}>Zero Conflitos</span>
            </div>
            <small style={{ color: '#6f8387' }}>
              Terminou uma melhoria ou correção? Junte as alterações para dentro da branch <b>main</b> com um único clique.
            </small>
          </div>

          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button
              onClick={() => setGitSetupOpen(true)}
              style={{
                background: '#133538',
                border: '1px solid #20d6c7',
                color: '#20d6c7',
                borderRadius: '4px',
                padding: '5px 12px',
                fontSize: '11px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '5px',
                fontWeight: 600
              }}
            >
              <Sparkles size={12} /> Auto-Configurar Git na VM
            </button>
            <button
              onClick={() => setShowTokenInput(!showTokenInput)}
              style={{
                background: 'transparent',
                border: '1px solid #1f2e32',
                color: '#8fa4a8',
                borderRadius: '4px',
                padding: '5px 10px',
                fontSize: '11px',
                cursor: 'pointer'
              }}
            >
              {showTokenInput ? 'Ocultar Config' : '⚙️ GitHub Token'}
            </button>
          </div>
        </div>

        {showTokenInput && (
          <div style={{ background: '#070a0c', padding: '12px', borderRadius: '6px', border: '1px solid #19272b', marginBottom: '14px', fontSize: '11px' }}>
            <label style={{ display: 'block', color: '#8fa4a8', marginBottom: '4px' }}>
              GitHub Personal Access Token (Opcional - caso queira registrar o PR formal no site do GitHub):
            </label>
            <input 
              type="password"
              placeholder="ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxx"
              value={githubToken}
              onChange={e => setGithubToken(e.target.value)}
              style={{
                width: '100%',
                maxWidth: '450px',
                background: '#0e1618',
                border: '1px solid #1f3035',
                color: '#d9e2e1',
                padding: '6px 10px',
                borderRadius: '4px',
                fontSize: '11px'
              }}
            />
            <div style={{ display: 'block', color: '#8fa4a8', fontSize: '11px', marginTop: '8px', lineHeight: '1.6', background: '#0e1619', padding: '8px 10px', borderRadius: '4px', border: '1px solid #162428' }}>
              <span style={{ color: '#20d6c7', fontWeight: 600 }}>💡 Como funciona a autenticação:</span><br/>
              • <b>Na sua VM (Nuvem):</b> Só precisa do Git instalado e do projeto clonado (<code>git clone</code>). Se for repositório privado, adicione a chave SSH da VM como Deploy Key no GitHub.<br/>
              • <b>No CloudOps Hub:</b> Cole seu token aqui se estiver acessando de outro dispositivo para criar PRs pela API oficial. Se estiver no seu PC onde já programa, pode deixar em branco que o Hub usa o Git local já autenticado!
            </div>
          </div>
        )}

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '14px', background: '#070a0c', padding: '14px', borderRadius: '6px', border: '1px solid #142023' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div>
              <span style={{ color: '#6f8387', display: 'block', fontSize: '9px', textTransform: 'uppercase' }}>Origem (Melhoria)</span>
              <select
                value={mergeSourceBranch}
                onChange={e => setMergeSourceBranch(e.target.value)}
                style={{ background: '#0e1618', border: '1px solid #1f3035', borderRadius: '4px', color: '#20d6c7', fontSize: '12px', padding: '4px 8px', fontWeight: 600, marginTop: '2px' }}
              >
                <option value="develop">develop (Desenvolvimento)</option>
                <option value="hotfix">hotfix (Correção Urgente)</option>
              </select>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', padding: '0 6px', color: '#52666a', marginTop: '12px' }}>
              <ArrowRight size={16} />
            </div>

            <div>
              <span style={{ color: '#6f8387', display: 'block', fontSize: '9px', textTransform: 'uppercase' }}>Destino (Produção)</span>
              <div style={{ background: '#0e1618', border: '1px solid #142023', borderRadius: '4px', color: '#a3e635', fontSize: '12px', padding: '4px 10px', fontWeight: 600, marginTop: '2px' }}>
                main (Produção)
              </div>
            </div>
          </div>

          <button
            className="primary-button"
            disabled={isMerging || isDeploying || isRollingBack}
            onClick={triggerPullRequestAndMerge}
            style={{ padding: '8px 18px', fontWeight: 600, background: '#137770', borderColor: '#20d6c7' }}
          >
            {isMerging ? (
              <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <RefreshCw size={14} className="spin" /> Mesclando Branches...
              </span>
            ) : (
              <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <GitMerge size={14} /> Fazer Pull Request & Merge
              </span>
            )}
          </button>
        </div>
      </div>
      )}

      {/* Seção 2: Cards de Aplicações */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '10px' }}>
        <div>
          <h3 style={{ margin: 0, fontSize: '15px', color: '#d9e2e1' }}>Aplicações em Execução na VM</h3>
          <small style={{ color: '#6f8387' }}>Gerencie deploys contínuos, reinicializações e novos clones de repositórios</small>
        </div>
        {canDeploy && (
          <button 
            className="primary-button"
            onClick={() => setCloneRepoOpen(true)}
            style={{ padding: '6px 14px', fontSize: '11px', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '6px' }}
          >
            <FolderPlus size={13} /> Clonar Novo Projeto do GitHub
          </button>
        )}
      </div>

      {!server ? (
        <div className="panel" style={{ padding: '40px 20px', textAlign: 'center', marginBottom: '20px' }}>
          <div style={{ display: 'inline-flex', padding: '14px', borderRadius: '50%', background: 'rgba(32, 214, 199, 0.08)', marginBottom: '14px', color: '#20d6c7' }}>
            <Rocket size={32} />
          </div>
          <h3 style={{ margin: '0 0 6px', fontSize: '16px', color: '#d9e2e1' }}>Nenhuma VM Conectada</h3>
          <p style={{ margin: '0 0 18px', fontSize: '12px', color: '#6f8387', maxWidth: '460px', marginInline: 'auto' }}>
            Conecte sua máquina virtual para gerenciar pipelines de CI/CD, deploys contínuos e rollbacks de emergência.
          </p>
        </div>
      ) : !isMaster || !isOracleProdNode(server) || isMicro ? (
        <div className="panel" style={{ padding: '36px 20px', textAlign: 'center', marginBottom: '20px' }}>
          <div style={{ display: 'inline-flex', padding: '12px', borderRadius: '50%', background: 'rgba(32, 214, 199, 0.08)', marginBottom: '12px', color: '#20d6c7' }}>
            <Rocket size={28} />
          </div>
          <h3 style={{ margin: '0 0 6px', fontSize: '16px', color: '#d9e2e1' }}>Nenhuma Aplicação em Execução</h3>
          <p style={{ margin: '0 0 18px', fontSize: '12px', color: '#6f8387', maxWidth: '460px', marginInline: 'auto' }}>
            {isMicro
              ? 'A instância cloudops-micro-02 é dedicada a robôs e não executa o pipeline de deploy da Oracle Prod.'
              : 'Este nó conectado está isolado dos projetos da Oracle Prod.'}
          </p>
        </div>
      ) : (
      <div className="overview-grid" style={{ marginBottom: '20px' }}>
        {/* Card do Furdunço Café & Cultura com Rollback */}
        <div className="panel" style={{ padding: '20px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '14px' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                <span className="status-dot emerald" />
                <h3 style={{ margin: 0, fontSize: '15px' }}>Furdunço Café & Cultura (Cardápio Digital)</h3>
              </div>
              <small style={{ color: '#6f8387' }}>Repositório: furdunco_cafe_cultura | Host VM: 3004 ➔ 3001</small>
            </div>
            <span className="status-text emerald">Produção Ativa</span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', background: '#070a0c', padding: '12px', borderRadius: '6px', border: '1px solid #142023', marginBottom: '16px', fontSize: '11px' }}>
            <div>
              <span style={{ color: '#6f8387', display: 'block', fontSize: '9px', textTransform: 'uppercase' }}>Bucket & Banco</span>
              <strong style={{ color: '#20d6c7', display: 'block', marginTop: '4px' }}>furdunco-fotos • furdunco_db</strong>
            </div>
            <div>
              <span style={{ color: '#6f8387', display: 'block', fontSize: '9px', textTransform: 'uppercase' }}>Domínio Público</span>
              <strong style={{ color: '#d9e2e1', display: 'block', marginTop: '4px' }}>furdunco-cafe-cultura.vercel.app</strong>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
            <span style={{ fontSize: '10px', color: '#52666a' }}>
              Conexão SSH Real com a Oracle Cloud
            </span>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <button 
                className="refresh-button"
                disabled={isDeploying || isMerging || isRollingBack}
                onClick={() => triggerRollback('furdunco_cafe_cultura')}
                title="Desfaz a última alteração e restaura a versão anterior na VM"
                style={{
                  background: '#161009',
                  borderColor: '#8c4b18',
                  color: '#f59e0b',
                  fontSize: '11px',
                  padding: '7px 12px'
                }}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                  <RotateCcw size={12} /> Rollback
                </span>
              </button>

              <button 
                className="primary-button"
                disabled={isDeploying || isMerging || isRollingBack}
                onClick={() => triggerDeploy('furdunco_cafe_cultura')}
                style={{ padding: '7px 16px', fontWeight: 600 }}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Rocket size={14} /> Fazer Deploy Agora
                </span>
              </button>
            </div>
          </div>
        </div>

        {/* Card do Cardápio Digital com Rollback */}
        <div className="panel" style={{ padding: '20px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '14px' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                <span className="status-dot emerald" />
                <h3 style={{ margin: 0, fontSize: '15px' }}>Boteco Sivirino (Cardápio Digital)</h3>
              </div>
              <small style={{ color: '#6f8387' }}>Repositório: cardapio_digital | Host VM: 3002 ➔ 3001</small>
            </div>
            <span className="status-text emerald">Produção Ativa</span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', background: '#070a0c', padding: '12px', borderRadius: '6px', border: '1px solid #142023', marginBottom: '16px', fontSize: '11px' }}>
            <div>
              <span style={{ color: '#6f8387', display: 'block', fontSize: '9px', textTransform: 'uppercase' }}>Branch Alvo</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '4px' }}>
                <GitBranch size={13} style={{ color: '#20d6c7' }} />
                <select 
                  value={selectedBranch} 
                  onChange={e => setSelectedBranch(e.target.value)}
                  style={{ background: '#0e1618', border: '1px solid #1b282b', borderRadius: '4px', color: '#d9e2e1', fontSize: '11px', padding: '2px 6px' }}
                >
                  <option value="main">main (Produção)</option>
                  <option value="develop">develop (Staging)</option>
                  <option value="hotfix">hotfix</option>
                </select>
              </div>
            </div>
            <div>
              <span style={{ color: '#6f8387', display: 'block', fontSize: '9px', textTransform: 'uppercase' }}>Última Versão no Ar</span>
              <strong style={{ color: '#d9e2e1', display: 'block', marginTop: '4px' }}>{lastDeployTime}</strong>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
            <span style={{ fontSize: '10px', color: '#52666a' }}>
              Conexão SSH Real com a Oracle Cloud
            </span>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              {/* Botão de Rollback */}
              <button 
                className="refresh-button"
                disabled={isDeploying || isMerging || isRollingBack}
                onClick={() => triggerRollback('cardapio_digital')}
                title="Desfaz a última alteração e restaura a versão anterior na VM"
                style={{
                  background: '#161009',
                  borderColor: '#8c4b18',
                  color: '#f59e0b',
                  fontSize: '11px',
                  padding: '7px 12px'
                }}
              >
                {isRollingBack ? (
                  <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                    <RefreshCw size={12} className="spin" /> Revertendo...
                  </span>
                ) : (
                  <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                    <RotateCcw size={12} /> Rollback
                  </span>
                )}
              </button>

              {/* Botão de Deploy */}
              <button 
                className="primary-button"
                disabled={isDeploying || isMerging || isRollingBack}
                onClick={() => triggerDeploy('cardapio_digital')}
                style={{ padding: '7px 16px', fontWeight: 600 }}
              >
                {isDeploying ? (
                  <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <RefreshCw size={14} className="spin" /> Fazendo Deploy...
                  </span>
                ) : (
                  <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <Rocket size={14} /> Fazer Deploy Agora
                  </span>
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Card da Lottus API */}
        <div className="panel" style={{ padding: '20px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '14px' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                <span className="status-dot emerald" />
                <h3 style={{ margin: 0, fontSize: '15px' }}>Lottus API (Corporativo)</h3>
              </div>
              <small style={{ color: '#6f8387' }}>Host: api.lottus.com.br | Porta: 3001</small>
            </div>
            <span className="status-text emerald">PM2 Online</span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', background: '#070a0c', padding: '12px', borderRadius: '6px', border: '1px solid #142023', marginBottom: '16px', fontSize: '11px' }}>
            <div>
              <span style={{ color: '#6f8387', display: 'block', fontSize: '9px', textTransform: 'uppercase' }}>Branch</span>
              <strong style={{ color: '#d9e2e1', display: 'block', marginTop: '4px' }}>main</strong>
            </div>
            <div>
              <span style={{ color: '#6f8387', display: 'block', fontSize: '9px', textTransform: 'uppercase' }}>Gerenciador de Processos</span>
              <strong style={{ color: '#d9e2e1', display: 'block', marginTop: '4px' }}>PM2 Cluster Mode</strong>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '10px', color: '#52666a' }}>
              Memória: ~14.7 MB (Ultra leve)
            </span>
            <button 
              className="refresh-button"
              disabled={isDeploying || isMerging || isRollingBack}
              onClick={() => triggerDeploy('lottus-api')}
              style={{ padding: '7px 14px' }}
            >
              <RefreshCw size={13} /> Atualizar Lottus API
            </button>
          </div>
        </div>

        {/* Card da Plataforma de Inglês API */}
        <div className="panel" style={{ padding: '20px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '14px' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                <span className="status-dot emerald" />
                <h3 style={{ margin: 0, fontSize: '15px' }}>Plataforma de Idiomas (Inglês API)</h3>
              </div>
              <small style={{ color: '#6f8387' }}>Container: plataforma_ingles_api | Porta: 3003 ➔ 3002</small>
            </div>
            <span className="status-text emerald">Docker Ativo</span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', background: '#070a0c', padding: '12px', borderRadius: '6px', border: '1px solid #142023', marginBottom: '16px', fontSize: '11px' }}>
            <div>
              <span style={{ color: '#6f8387', display: 'block', fontSize: '9px', textTransform: 'uppercase' }}>Proxy Nginx</span>
              <strong style={{ color: '#d9e2e1', display: 'block', marginTop: '4px' }}>ingles.plataforma.com.br</strong>
            </div>
            <div>
              <span style={{ color: '#6f8387', display: 'block', fontSize: '9px', textTransform: 'uppercase' }}>Stack</span>
              <strong style={{ color: '#d9e2e1', display: 'block', marginTop: '4px' }}>Node.js 18 • Supabase / Postgres</strong>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '10px', color: '#52666a' }}>
              Porta: 0.0.0.0:3003 (Up 2 months)
            </span>
            <button 
              className="refresh-button"
              disabled={isDeploying || isMerging || isRollingBack}
              onClick={() => triggerDeploy('plataforma_ingles')}
              style={{ padding: '7px 14px' }}
            >
              <RefreshCw size={13} /> Reiniciar / Deploy Inglês API
            </button>
          </div>
        </div>

        {/* Card do FinControl (Gestão Financeira & Quitação de Dívidas) */}
        <div className="panel" style={{ padding: '20px', borderColor: 'rgba(16, 185, 129, 0.3)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '14px' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                <span className="status-dot emerald" />
                <h3 style={{ margin: 0, fontSize: '15px', color: '#f8fafc' }}>FinControl (Gestão Financeira & Dívidas)</h3>
              </div>
              <small style={{ color: '#6f8387' }}>Repositório: ViniScooper/controle-financeiro | VM: 3006 | Vercel Edge</small>
            </div>
            <span className="status-text emerald">Produção Ativa</span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', background: '#070a0c', padding: '12px', borderRadius: '6px', border: '1px solid #142023', marginBottom: '16px', fontSize: '11px' }}>
            <div>
              <span style={{ color: '#6f8387', display: 'block', fontSize: '9px', textTransform: 'uppercase' }}>Branch & Git</span>
              <strong style={{ color: '#34d399', display: 'flex', alignItems: 'center', gap: '4px', marginTop: '4px' }}>
                <GitBranch size={12} /> main (Produção)
              </strong>
            </div>
            <div>
              <span style={{ color: '#6f8387', display: 'block', fontSize: '9px', textTransform: 'uppercase' }}>Acesso Online</span>
              <a 
                href="https://controle-financeiro-mauve-two.vercel.app/" 
                target="_blank" 
                rel="noreferrer"
                style={{ color: '#20d6c7', textDecoration: 'none', display: 'flex', alignItems: 'center', gap: '4px', marginTop: '4px', fontWeight: 600 }}
              >
                Abrir App ↗
              </a>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
            <span style={{ fontSize: '10px', color: '#52666a' }}>
              Stack: React Vite PWA + Node.js (Oracle ATP)
            </span>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              {/* Botão de Rollback */}
              <button 
                className="refresh-button"
                disabled={isDeploying || isMerging || isRollingBack || isDeployingVercel['controle-financeiro']}
                onClick={() => triggerRollback('controle-financeiro')}
                title="Desfaz a última alteração e restaura a versão anterior na VM"
                style={{
                  background: '#161009',
                  borderColor: '#8c4b18',
                  color: '#f59e0b',
                  fontSize: '11px',
                  padding: '7px 12px'
                }}
              >
                {isRollingBack ? (
                  <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                    <RefreshCw size={12} className="spin" /> Revertendo...
                  </span>
                ) : (
                  <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                    <RotateCcw size={12} /> Rollback VM
                  </span>
                )}
              </button>

              {/* Botão de Deploy Backend (VM) */}
              <button 
                className="primary-button"
                disabled={isDeploying || isMerging || isRollingBack || isDeployingVercel['controle-financeiro']}
                onClick={() => triggerDeploy('controle-financeiro')}
                title="Atualiza e reinicia o backend Node.js (porta 3006) na VM Oracle"
                style={{ padding: '7px 14px', fontWeight: 600, background: '#10b981', color: '#090d16', fontSize: '11px' }}
              >
                {isDeploying ? (
                  <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <RefreshCw size={13} className="spin" /> Deploy VM...
                  </span>
                ) : (
                  <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <Rocket size={13} /> Deploy Backend (VM)
                  </span>
                )}
              </button>

              {/* Botão de Deploy Frontend (Vercel) */}
              <button 
                className="primary-button"
                disabled={isDeploying || isMerging || isRollingBack || isDeployingVercel['controle-financeiro']}
                onClick={() => triggerVercelDeploy('controle-financeiro')}
                title="Compila e publica a interface frontend mais recente diretamente na Vercel Edge"
                style={{ 
                  padding: '7px 14px', 
                  fontWeight: 600, 
                  background: 'linear-gradient(135deg, #090d16 0%, #171d28 100%)', 
                  border: '1px solid #334155',
                  color: '#ffffff', 
                  fontSize: '11px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  cursor: isDeployingVercel['controle-financeiro'] ? 'not-allowed' : 'pointer'
                }}
              >
                {isDeployingVercel['controle-financeiro'] ? (
                  <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <RefreshCw size={13} className="spin" /> Publicando Vercel...
                  </span>
                ) : (
                  <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <VercelIcon size={12} color="#ffffff" /> Deploy Frontend (Vercel)
                  </span>
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Card Oficial do CloudOps Hub (Console DevOps & API) */}
        <div className="panel" style={{ padding: '20px', borderColor: 'rgba(32, 214, 199, 0.35)', background: 'linear-gradient(145deg, #091316, #060c0e)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '14px' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                <span className="status-dot emerald" />
                <h3 style={{ margin: 0, fontSize: '15px', color: '#f0fdfa' }}>CloudOps Hub (DevOps Cloud Console & API)</h3>
                <span style={{ fontSize: '9px', fontWeight: 800, padding: '2px 6px', borderRadius: '4px', background: 'rgba(32, 214, 199, 0.15)', color: '#20d6c7', border: '1px solid rgba(32, 214, 199, 0.3)' }}>
                  SISTEMA PRINCIPAL
                </span>
              </div>
              <small style={{ color: '#6f8387' }}>Repositório: ViniScooper/MY_VM_ORACLE | VM: 3005 (Fastify) | Vercel Edge</small>
            </div>
            <span className="status-text emerald">Produção Ativa</span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', background: '#070a0c', padding: '12px', borderRadius: '6px', border: '1px solid #142023', marginBottom: '16px', fontSize: '11px' }}>
            <div>
              <span style={{ color: '#6f8387', display: 'block', fontSize: '9px', textTransform: 'uppercase' }}>Branch & Git</span>
              <strong style={{ color: '#20d6c7', display: 'flex', alignItems: 'center', gap: '4px', marginTop: '4px' }}>
                <GitBranch size={12} /> main (Produção)
              </strong>
            </div>
            <div>
              <span style={{ color: '#6f8387', display: 'block', fontSize: '9px', textTransform: 'uppercase' }}>Acesso Online</span>
              <a 
                href="https://cloudops-hub-dun.vercel.app/" 
                target="_blank" 
                rel="noreferrer"
                style={{ color: '#20d6c7', textDecoration: 'none', display: 'flex', alignItems: 'center', gap: '4px', marginTop: '4px', fontWeight: 600 }}
              >
                Abrir Hub ↗
              </a>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
            <span style={{ fontSize: '10px', color: '#52666a' }}>
              Stack: Next.js 14 • Node.js Fastify • Oracle Cloud OCI • Zero Trust
            </span>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <button 
                className="refresh-button"
                disabled={isDeploying || isMerging || isRollingBack || isDeployingVercel['cloudops-hub']}
                onClick={() => triggerRollback('cloudops_hub')}
                title="Desfaz a última alteração e restaura a versão estável do Hub na VM"
                style={{
                  background: '#161009',
                  borderColor: '#8c4b18',
                  color: '#f59e0b',
                  fontSize: '11px',
                  padding: '7px 12px'
                }}
              >
                {isRollingBack ? (
                  <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                    <RefreshCw size={12} className="spin" /> Revertendo...
                  </span>
                ) : (
                  <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                    <RotateCcw size={12} /> Rollback VM
                  </span>
                )}
              </button>

              <button 
                className="primary-button"
                disabled={isDeploying || isMerging || isRollingBack || isDeployingVercel['cloudops-hub']}
                onClick={() => triggerDeploy('cloudops_hub')}
                title="Atualiza e reinicia o backend Fastify e console na VM"
                style={{ padding: '7px 14px', fontWeight: 600, background: '#20d6c7', color: '#03080a', fontSize: '11px' }}
              >
                {isDeploying ? (
                  <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <RefreshCw size={13} className="spin" /> Atualizando VM...
                  </span>
                ) : (
                  <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <Rocket size={13} /> Deploy VM
                  </span>
                )}
              </button>

              <button 
                className="primary-button"
                disabled={isDeploying || isMerging || isRollingBack || isDeployingVercel['cloudops-hub']}
                onClick={() => triggerVercelDeploy('cloudops-hub')}
                title="Publica a interface Next.js do CloudOps Hub na Vercel Edge"
                style={{ 
                  padding: '7px 14px', 
                  fontWeight: 600, 
                  background: 'linear-gradient(135deg, #090d16 0%, #171d28 100%)', 
                  border: '1px solid #334155',
                  color: '#ffffff', 
                  fontSize: '11px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  cursor: isDeployingVercel['cloudops-hub'] ? 'not-allowed' : 'pointer'
                }}
              >
                {isDeployingVercel['cloudops-hub'] ? (
                  <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <RefreshCw size={13} className="spin" /> Publicando Vercel...
                  </span>
                ) : (
                  <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <VercelIcon size={12} color="#ffffff" /> Deploy Frontend (Vercel)
                  </span>
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Cards de Novos Projetos Clonados Dinamicamente */}
        {customProjects.map((proj, idx) => (
          <div key={idx} className="panel" style={{ padding: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '14px' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                  <span className="status-dot emerald" />
                  <h3 style={{ margin: 0, fontSize: '15px' }}>{proj.name}</h3>
                </div>
                <small style={{ color: '#6f8387' }}>Modo: {proj.runMode.toUpperCase()} | Porta: {proj.port}</small>
              </div>
              <span className="status-text emerald">Ativo na VM</span>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', background: '#070a0c', padding: '12px', borderRadius: '6px', border: '1px solid #142023', marginBottom: '16px', fontSize: '11px' }}>
              <div>
                <span style={{ color: '#6f8387', display: 'block', fontSize: '9px', textTransform: 'uppercase' }}>Branch</span>
                <strong style={{ color: '#d9e2e1', display: 'block', marginTop: '4px' }}>{proj.branch}</strong>
              </div>
              <div>
                <span style={{ color: '#6f8387', display: 'block', fontSize: '9px', textTransform: 'uppercase' }}>Status</span>
                <strong style={{ color: '#a3e635', display: 'block', marginTop: '4px' }}>Healthy</strong>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button 
                className="primary-button"
                disabled={isDeploying || isMerging || isRollingBack}
                onClick={() => triggerDeploy(proj.name)}
                style={{ padding: '7px 14px' }}
              >
                <Rocket size={13} /> Fazer Deploy
              </button>
            </div>
          </div>
        ))}
      </div>
      )}

      {/* Seção 3: Terminal de Saída do Deploy */}
      <section className="panel" style={{ marginBottom: '20px' }}>
        <div className="panel-header">
          <div>
            <h3 style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Terminal size={15} style={{ color: '#20d6c7' }} /> Console de Execução do Pipeline (Saída SSH Real)
            </h3>
            <p>Acompanhe em tempo real os comandos executados fisicamente dentro da sua VM na Oracle Cloud</p>
          </div>
        </div>
        <div 
          style={{ 
            background: '#070a0c', 
            border: '1px solid #142023', 
            borderRadius: '6px', 
            padding: '14px', 
            maxHeight: '220px', 
            overflowY: 'auto',
            fontFamily: 'Consolas, Monaco, monospace', 
            fontSize: '11px',
            color: '#a3e635',
            lineHeight: '1.6'
          }}
        >
          {deployLogs.length === 0 ? (
            <div style={{ color: '#6f8387', textAlign: 'center', padding: '16px' }}>
              Nenhum processo em execução. Clique em <b>"Fazer Deploy Agora"</b> para acionar o pipeline SSH na VM ou <b>"Rollback"</b> para reverter.
            </div>
          ) : (
            deployLogs.map((line, idx) => (
              <div key={idx}>{line}</div>
            ))
          )}
        </div>
      </section>

      {/* Seção 4: Histórico & Auditoria de Deploys */}
      <section className="panel">
        <div className="panel-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <h3 style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <History size={16} style={{ color: '#20d6c7' }} /> Histórico & Auditoria de Deploys
            </h3>
            <p>Rastreabilidade completa de todas as alterações, branches, reversões e horários de deploy</p>
          </div>
          <button 
            onClick={fetchHistory}
            className="refresh-button"
            style={{ fontSize: '10px', padding: '4px 8px' }}
          >
            <RefreshCw size={11} /> Atualizar Histórico
          </button>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11px', textAlign: 'left' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid #182528', color: '#6f8387', textTransform: 'uppercase', fontSize: '9px' }}>
                <th style={{ padding: '10px 12px' }}>Data / Hora</th>
                <th style={{ padding: '10px 12px' }}>Projeto</th>
                <th style={{ padding: '10px 12px' }}>Tipo</th>
                <th style={{ padding: '10px 12px' }}>Branch / Commit</th>
                <th style={{ padding: '10px 12px' }}>Descrição</th>
                <th style={{ padding: '10px 12px' }}>Duração</th>
                <th style={{ padding: '10px 12px' }}>Status</th>
              </tr>
            </thead>
            <tbody>
              {history.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ padding: '20px', textAlign: 'center', color: '#6f8387' }}>
                    Nenhum registro no histórico de auditoria.
                  </td>
                </tr>
              ) : (
                history.map((rec) => (
                  <tr key={rec.id} style={{ borderBottom: '1px solid #0f181a', color: '#d9e2e1' }}>
                    <td style={{ padding: '10px 12px', whiteSpace: 'nowrap', color: '#8fa4a8' }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                        <Clock size={11} /> {rec.timestamp}
                      </span>
                    </td>
                    <td style={{ padding: '10px 12px', fontWeight: 600 }}>{rec.project}</td>
                    <td style={{ padding: '10px 12px' }}>
                      <span 
                        style={{
                          padding: '2px 6px',
                          borderRadius: '4px',
                          fontSize: '9px',
                          fontWeight: 700,
                          background: rec.type === 'ROLLBACK' ? 'rgba(245, 158, 11, 0.15)' : 'rgba(32, 214, 199, 0.15)',
                          color: rec.type === 'ROLLBACK' ? '#f59e0b' : '#20d6c7',
                          border: `1px solid ${rec.type === 'ROLLBACK' ? 'rgba(245, 158, 11, 0.3)' : 'rgba(32, 214, 199, 0.3)'}`
                        }}
                      >
                        {rec.type}
                      </span>
                    </td>
                    <td style={{ padding: '10px 12px' }}>
                      <span style={{ fontFamily: 'Consolas, monospace', color: '#20d6c7' }}>
                        {rec.branch}@{rec.commitHash}
                      </span>
                    </td>
                    <td style={{ padding: '10px 12px', maxWidth: '280px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: '#a2b3b6' }}>
                      {rec.commitMessage}
                    </td>
                    <td style={{ padding: '10px 12px', color: '#6f8387' }}>{rec.duration}</td>
                    <td style={{ padding: '10px 12px' }}>
                      <span 
                        className={`status-text ${rec.status === 'Sucesso' ? 'emerald' : 'red'}`}
                        style={{ fontSize: '11px' }}
                      >
                        {rec.status === 'Sucesso' ? '● Sucesso' : '● Falha'}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Modal de Auto-Configuração do Git na VM */}
      <GitSetupModal 
        isOpen={gitSetupOpen} 
        onClose={() => setGitSetupOpen(false)} 
        doAction={doAction}
        server={server}
      />

      {/* Modal de Clonar & Subir Novo Projeto do GitHub */}
      <CloneRepoModal 
        isOpen={cloneRepoOpen}
        onClose={() => setCloneRepoOpen(false)}
        doAction={doAction}
        server={server}
        onProjectAdded={p => setCustomProjects(prev => [...prev, p])}
      />
    </div>
  )
}
