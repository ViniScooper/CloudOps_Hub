'use client'

import React from 'react'
import {
  MoreHorizontal, ArrowUpRight, RotateCcw, Database, Cloud, Archive, Copy, ExternalLink, Server, ShieldCheck
} from 'lucide-react'
import { getApiUrl } from '../lib/api'
import { useWorkspace } from '../context/WorkspaceContext'
import { isMicroNode, isS23Node, nodeHasCapability } from '../lib/nodeCapabilities'
import { ResourceHistoryChart } from './ResourceHistoryChart'
import { VmBotsSection } from './VmBotsSection'
import { ThreatShieldCard } from './ThreatShieldCard'

interface DashboardViewProps {
  server: any
  currentUser?: any
  serverList: any[]
  containers: any[]
  setServer: (server: any) => void
  setActive: (tab: string) => void
  doAction: (msg: string) => void
}

export function DashboardView({
  server,
  currentUser,
  serverList,
  containers,
  setServer,
  setActive,
  doAction
}: DashboardViewProps) {
  const { setConnectModalOpen, handleDockerAction, isAdminUser, fetchLiveSystemMetrics } = useWorkspace()
  const [checkingS23, setCheckingS23] = React.useState(false)
  if (!server) {
    return (
      <div style={{
        textAlign: 'center',
        padding: '60px 24px',
        background: 'linear-gradient(180deg, rgba(16, 28, 32, 0.6) 0%, rgba(7, 14, 17, 0.8) 100%)',
        borderRadius: '16px',
        border: '1px dashed rgba(32, 214, 199, 0.3)',
        marginTop: '20px'
      }}>
        <div style={{
          display: 'inline-flex',
          padding: '16px',
          borderRadius: '50%',
          background: 'rgba(32, 214, 199, 0.1)',
          color: '#20d6c7',
          marginBottom: '16px'
        }}>
          <Server size={36} />
        </div>
        <h2 style={{ fontSize: '20px', color: '#f0fdfa', margin: '0 0 8px', fontWeight: 600 }}>
          Nenhum Servidor Conectado
        </h2>
        <p style={{ fontSize: '13px', color: '#829396', maxWidth: '460px', margin: '0 auto 24px', lineHeight: 1.5 }}>
          Seu ambiente está limpo e pronto. Conecte sua máquina virtual (Oracle Cloud, AWS EC2, DigitalOcean ou VPS própria) via SSH para começar a monitorar telemetria, gerenciar Docker e criar túneis de borda.
        </p>
        <button
          className="primary-button"
          style={{ padding: '10px 20px', fontSize: '13px', margin: '0 auto' }}
          onClick={() => setConnectModalOpen(true)}
        >
          + Conectar Minha Primeira VM / VPS (SSH)
        </button>
      </div>
    )
  }

  const isMaster = isAdminUser
  const isMicro = isMaster && isMicroNode(server)
  const isS23 = isS23Node(server)

  return (
    <>
      {/* Gráfico de Telemetria em Tempo Real no Topo (Padrão Grafana / Datadog) */}
      {isMaster && !isMicro && !isS23 && (
        <ResourceHistoryChart doAction={doAction} />
      )}

      <div className="section-heading">
        <div>
          <h2>Infraestrutura Conectada</h2>
          <p>Servidores monitorados em tempo real na nuvem.</p>
        </div>
        <span className="updated">
          <span className="live-dot" /> Atualizado agora mesmo
        </span>
      </div>

      <section className="panel resource-panel">
        <div className="panel-header">
          <div>
            <h3>Instâncias e Nós Cloud</h3>
            <p>{serverList.length} servidor(es) conectado(s) · {containers.length} containers ativos</p>
          </div>
          <button className="panel-menu" onClick={() => doAction('Visualizando nós')} aria-label="Mais opções">
            <MoreHorizontal size={18} />
          </button>
        </div>

        <div className="resource-table">
          <div className="resource-table-head">
            <span>Resource</span>
            <span>Provider / region</span>
            <span>Type</span>
            <span>CPU</span>
            <span>Memory</span>
            <span>Status</span>
            <span />
          </div>

          {serverList.map(item => (
            <div className={`resource-row ${item.id === server.id ? 'selected' : ''}`} key={item.id}>
              <div className="resource-name">
                <span className={`provider-mark small ${item.color || 'oracle'}`}>
                  {isS23Node(item) ? 'EDGE' : item.provider?.toLowerCase().includes('aws') ? 'AWS' : 'OC'}
                </span>
                <span>
                  <strong>{item.name}</strong>
                  <small>{item.ip}</small>
                </span>
              </div>
              <span className="resource-provider">
                {item.provider}
                <small>{item.region}</small>
              </span>
              <span className="resource-type">{item.type}</span>
              <span className="resource-number">{String(item.cpu || '0').replace('%', '')}%</span>
              <span className="resource-number">{String(item.ram || '0').replace('%', '')}%</span>
              <span className="resource-status good">
                <span className="status-dot emerald" />
                {item.status}
              </span>
              <button 
                className="row-menu" 
                onClick={() => { setServer(item); doAction(`Selecionado: ${item.name}`) }} 
                aria-label={`Abrir ${item.name}`}
              >
                <ArrowUpRight size={15} />
              </button>
            </div>
          ))}
        </div>

        <button className="view-all" onClick={() => setActive('Docker')}>
          Ver todos os containers e serviços <span>→</span>
        </button>
      </section>

      {/* Threat Shield & Defesa de Borda (Somente admin e nós com capacidade 'security') */}
      {isAdminUser && nodeHasCapability(server, 'security') && (
        <ThreatShieldCard 
          server={server} 
          doAction={doAction} 
          onNavigateToLogs={() => setActive('Docker')} 
        />
      )}

      {/* Card exclusivo de status do Edge Homelab (Galaxy S23 FE) */}
      {isS23 && (() => {
        const isOffline = server?.status === 'Offline'
        return (
          <section
            className="panel"
            style={{
              marginTop: '20px',
              borderLeft: `3px solid ${isOffline ? '#ef4444' : '#20d6c7'}`
            }}
          >
            <div className="panel-header" style={{ flexWrap: 'wrap', gap: '12px' }}>
              <div>
                <h3>Galaxy S23 FE — Edge Homelab (Ubuntu 26.04 ARM64)</h3>
                <p>Nó isolado via Túnel SSH Reverso (127.0.0.1:18022) · HTTP Proxy (:18080) · Sem containers ou bancos herdados.</p>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span
                  className={`status-text ${isOffline ? '' : 'emerald'}`}
                  style={isOffline ? { color: '#f87171', fontWeight: 700 } : undefined}
                >
                  {isOffline ? '● Offline · Túnel Inativo' : '● Online · Túnel Ativo'}
                </span>
                <button
                  type="button"
                  disabled={checkingS23}
                  onClick={async () => {
                    setCheckingS23(true)
                    doAction('Verificando conectividade SSH com o Galaxy S23 FE (:18022)...')
                    try {
                      await fetchLiveSystemMetrics(server)
                      doAction('Verificação do Galaxy S23 FE concluída.')
                    } finally {
                      setCheckingS23(false)
                    }
                  }}
                  style={{
                    background: 'rgba(32, 214, 199, 0.12)',
                    border: '1px solid rgba(32, 214, 199, 0.35)',
                    color: '#20d6c7',
                    borderRadius: '6px',
                    padding: '5px 10px',
                    fontSize: '11px',
                    fontWeight: 600,
                    cursor: checkingS23 ? 'wait' : 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px'
                  }}
                >
                  <RotateCcw size={12} />
                  {checkingS23 ? 'Verificando...' : 'Verificar Agora'}
                </button>
              </div>
            </div>
            <div style={{ padding: '0 20px 18px', fontSize: '12px', color: '#9ab0af', display: 'flex', flexWrap: 'wrap', gap: '16px' }}>
              <span><strong>Arquitetura:</strong> aarch64 (Exynos/ARM64)</span>
              <span><strong>Usuário SSH:</strong> u0_a720</span>
              <span><strong>Porta SSH (Oracle Loopback):</strong> 18022</span>
              <span><strong>Porta Web Local:</strong> 18080</span>
              {server?.uptime && <span><strong>Uptime:</strong> {server.uptime}</span>}
              {server?.latencyMs != null && <span><strong>Latência:</strong> {server.latencyMs}ms</span>}
              {server?.lastCheckedAt && <span><strong>Última checagem:</strong> {server.lastCheckedAt}</span>}
            </div>
          </section>
        )
      })()}

      {/* Robôs & Automações da VM Ativa (Exclusivo da conta Master e VMs Oracle) */}
      {isMaster && !isS23 && (
        <VmBotsSection 
          server={server} 
          doAction={doAction} 
          onOpenScraperModal={() => setActive('VM Scraper')} 
        />
      )}

      {/* Bancos de Dados & Histórico ATP (Apenas na VM Principal do Administrador Master) */}
      {isMaster && !isMicro && !isS23 && (
        <>
          <div className="section-heading lower-heading">
            <div>
              <h2>Bancos de Dados & Armazenamento</h2>
              <p>MySQL 8.0, dumps contínuos e Oracle Cloud Object Storage.</p>
            </div>
            <button className="text-action" title="Ir para o gerenciamento de buckets do Oracle Object Storage" onClick={() => setActive('Storage')}>
              Gerenciar Buckets <ArrowUpRight size={13} />
            </button>
          </div>

      <div className="overview-grid lower-grid">
        <section className="panel containers-panel">
          <div className="panel-header">
            <div>
              <h3>Bancos de Dados & Backend ({server.name})</h3>
              <p>Containers de banco de dados e serviços ativos</p>
            </div>
            <button className="panel-menu" title="Ver todos os containers no gerenciador Docker" onClick={() => setActive('Docker')} aria-label="Mais opções">
              <MoreHorizontal size={18} />
            </button>
          </div>

          <div className="container-list">
            {containers.length === 0 ? (
              <div style={{ padding: '32px 16px', textAlign: 'center', color: '#6f8387' }}>
                <p style={{ margin: '0 0 6px', fontSize: '13px', color: '#d9e2e1', fontWeight: 600 }}>Nenhum container Docker ativo</p>
                <small style={{ fontSize: '11px', color: '#6f8387' }}>Nenhum container em execução nesta VM no momento.</small>
              </div>
            ) : (
              containers.filter(c => c.name.includes('db') || c.name.includes('mysql') || c.name.includes('backend')).map(item => (
                <div className="container-row" key={item.name}>
                  <span className={`status-dot ${item.color || 'emerald'}`} />
                  <div className="container-info">
                    <strong>{item.name}</strong>
                    <small>{item.image} · Porta {item.port}</small>
                  </div>
                  <span className={`status-text ${item.color || 'emerald'}`}>{item.status}</span>
                  <div className="container-stats">
                    <span><b>{item.cpu || '0%'}</b><small>CPU</small></span>
                    <span><b>{item.memory || '0 MB'}</b><small>RAM</small></span>
                  </div>
                  <button
                    className="row-menu"
                    title={`Reiniciar container ${item.name}`}
                    onClick={() => {
                      if (!nodeHasCapability(server, 'docker') || isMicro) return
                      handleDockerAction(item.name, 'restart')
                    }}
                    aria-label={`Opções de ${item.name}`}
                  >
                    <RotateCcw size={14} />
                  </button>
                </div>
              ))
            )}
          </div>

          <button className="view-all" title="Abrir painel completo de Docker com todos os containers da VM" onClick={() => setActive('Docker')}>
            {containers.length === 0 ? 'Gerenciar Docker nesta VM' : `Ver todos os ${containers.length} containers (incluindo Nginx e Túneis)`} <span>→</span>
          </button>
        </section>
        
        <section className="panel database-card">
          <div className="panel-header">
            <div>
              <h3>Serviços de Dados & DBA</h3>
              <p>Bancos Gerenciados OCI & Containers Locais</p>
            </div>
            <Database size={18} className="database-icon" />
          </div>

          {/* Banco de Dados em Nuvem: Oracle Autonomous Database (ATP) */}
          <div className="data-service" style={{ border: '1px solid rgba(16, 185, 129, 0.4)', background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.08) 0%, rgba(13, 20, 24, 0.6) 100%)', borderRadius: '8px', padding: '10px 12px', marginBottom: '10px' }}>
            <span className="service-icon" style={{ background: 'rgba(16, 185, 129, 0.2)', color: '#10b981' }}>
              <Database size={16} />
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                <strong style={{ color: '#f0fdfa', fontSize: '13px' }}>cloudopshub (Oracle ATP)</strong>
                <span style={{ fontSize: '10px', background: 'rgba(16, 185, 129, 0.15)', color: '#10b981', border: '1px solid rgba(16, 185, 129, 0.3)', padding: '1px 6px', borderRadius: '4px', fontWeight: 700 }}>100% Online</span>
                <span style={{ fontSize: '10px', background: 'rgba(32, 214, 199, 0.15)', color: '#20d6c7', border: '1px solid rgba(32, 214, 199, 0.3)', padding: '1px 6px', borderRadius: '4px', fontWeight: 600 }}>🛡️ Guardião Anti-Sono Ativo (24/7)</span>
              </div>
              <small style={{ color: '#9ca3af', display: 'block', fontSize: '11px', marginTop: '2px' }}>
                Always Free OCI · Oracle Autonomous Transaction Processing (sa-saopaulo-1) · Redundância Node.js + Crontab Linux
              </small>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '7px' }}>
                <span style={{ fontSize: '10px', padding: '2px 7px', borderRadius: '4px', background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)', color: '#d1d5db' }}>
                  Esquema Ativo: <b style={{ color: '#20d6c7' }}>CLOUDOPS_USERS (6 contas)</b>
                </span>
                <span style={{ fontSize: '10px', padding: '2px 7px', borderRadius: '4px', background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)', color: '#d1d5db' }}>
                  Sessões: <b style={{ color: '#a3e635' }}>Pool ORDS Ativo (666ms)</b>
                </span>
                <span style={{ fontSize: '10px', padding: '2px 7px', borderRadius: '4px', background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)', color: '#d1d5db' }}>
                  Anti-Sono: <b style={{ color: '#10b981' }}>Crontab 06:00 + Node.js 12h</b>
                </span>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span className="status-text emerald" style={{ fontSize: '11px', display: 'flex', alignItems: 'center', gap: '4px', color: '#10b981', fontWeight: 600 }}>
                <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: '#10b981', display: 'inline-block', boxShadow: '0 0 6px #10b981' }}></span>
                Ativo & Desperto
              </span>
              <a
                href="https://g31ac88bc331093-cloudopshub.adb.sa-saopaulo-1.oraclecloudapps.com/ords/sql-developer"
                target="_blank"
                rel="noreferrer"
                className="action-btn"
                style={{
                  fontSize: '11px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  padding: '4px 8px',
                  borderRadius: '4px',
                  background: 'rgba(32, 214, 199, 0.15)',
                  color: '#20d6c7',
                  border: '1px solid rgba(32, 214, 199, 0.3)',
                  textDecoration: 'none',
                  fontWeight: 600,
                  cursor: 'pointer'
                }}
              >
                SQL Developer ↗
              </a>
            </div>
          </div>

          {(() => {
            const dbContainers = containers.filter(c => 
              c.name.includes('db') || 
              c.name.includes('mysql') || 
              c.name.includes('postgres') || 
              c.name.includes('redis') || 
              c.name.includes('mongo')
            )

            return (
              <>
                {dbContainers.length > 0 ? (
                  dbContainers.map(c => (
                    <div className="data-service" key={c.name} style={{ marginBottom: '8px' }}>
                      <span className="service-icon postgres"><Database size={16} /></span>
                      <div style={{ flex: 1 }}>
                        <strong>{c.name.toUpperCase()} ({c.image})</strong>
                        <small>Porta {c.port || 'Padrão'} · Docker Local na VM</small>
                      </div>
                      <span className="status-text emerald">Healthy</span>
                    </div>
                  ))
                ) : (
                  <div style={{ padding: '8px 12px', background: 'rgba(255, 255, 255, 0.02)', borderRadius: '6px', marginBottom: '8px', border: '1px dashed rgba(255, 255, 255, 0.07)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span style={{ fontSize: '11px', color: '#829396' }}>
                      Nenhum container MySQL/Postgres local rodando nesta VM ({server.name}).
                    </span>
                    <button 
                      className="text-link" 
                      style={{ fontSize: '11px', color: '#20d6c7', background: 'none', border: 'none', cursor: 'pointer', padding: '2px 6px' }}
                      onClick={() => setActive('Docker')}
                    >
                      + Docker DB
                    </button>
                  </div>
                )}

                <div className="data-service" style={{ marginTop: '6px' }}>
                  <span className="service-icon managed"><Cloud size={16} /></span>
                  <div>
                    <strong>Cloud Object Storage</strong>
                    <small>OCI / AWS S3 Backup Pipeline</small>
                  </div>
                  <span className="status-text emerald">Pronto</span>
                </div>

                <div className="backup-row">
                  <span><Archive size={14} /> Rotina de Backup (.sql.gz)</span>
                  <button 
                    title="Executar backup do banco MySQL agora e compactar em .sql.gz" 
                    onClick={async () => {
                      doAction('Iniciando dump do MySQL boteco_db e compactação gzip...')
                      try {
                        const res = await fetch(getApiUrl('/api/backups/create'), { method: 'POST' })
                        const data = await res.json().catch(() => ({}))
                        if (res.ok && data.success) {
                          doAction(`✅ Snapshot gerado com sucesso: ${data.filename}! Salvo na VM.`)
                        } else {
                          doAction(`Aviso: ${data.error || `HTTP ${res.status}`}`)
                        }
                      } catch (err: any) {
                        doAction(`Erro ao gerar backup: ${err.message}`)
                      }
                    }}
                  >
                    <Copy size={13} /> Gerar Snapshot Agora
                  </button>
                </div>

                {/* Card do Guardião Watchdog 24/7 (Triggers estilo Zabbix) */}
                <div className="data-service" style={{ marginTop: '10px', borderLeft: '3px solid #10b981', background: 'rgba(16, 185, 129, 0.05)', padding: '12px 14px', flexWrap: 'wrap', gap: '10px' }}>
                  <span className="service-icon managed" style={{ background: 'rgba(16, 185, 129, 0.15)', color: '#10b981' }}>
                    <ShieldCheck size={16} />
                  </span>
                  <div style={{ flex: 1, minWidth: '180px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                      <strong style={{ color: '#f0fdfa', fontSize: '12.5px' }}>Guardião Watchdog 24/7 (Triggers SRE)</strong>
                      <span style={{ fontSize: '9.5px', fontWeight: 800, padding: '2px 6px', borderRadius: '4px', background: 'rgba(16, 185, 129, 0.15)', color: '#10b981' }}>
                        AUTO-CURA ATIVA (3M)
                      </span>
                    </div>
                    <small style={{ color: '#9ab0af', fontSize: '11px', display: 'block', marginTop: '3px' }}>
                      Triggers ativas: RAM &ge; 90% (Drop Cache) · Disco &ge; 85% (Prune) · Swap &ge; 65% · Containers HTTP Probe
                    </small>
                  </div>
                  <button
                    type="button"
                    title="Dispara um alerta de teste real para o WhatsApp de Vinicius"
                    onClick={async () => {
                      doAction('Disparando alerta de teste no WhatsApp (CallMeBot)...')
                      try {
                        const res = await fetch(getApiUrl('/api/watchdog/test-alert'), { method: 'POST' })
                        const data = await res.json().catch(() => ({}))
                        if (res.ok && data.success) {
                          doAction('✅ Alerta de teste enviado com sucesso para o WhatsApp!')
                        } else {
                          doAction(`Aviso: ${data.error || `HTTP ${res.status}`}`)
                        }
                      } catch (e: any) {
                        doAction(`Erro no teste: ${e.message}`)
                      }
                    }}
                    style={{
                      background: 'rgba(32, 214, 199, 0.1)',
                      border: '1px solid rgba(32, 214, 199, 0.3)',
                      color: '#20d6c7',
                      borderRadius: '6px',
                      fontSize: '11px',
                      fontWeight: 600,
                      padding: '6px 10px',
                      cursor: 'pointer',
                      whiteSpace: 'nowrap'
                    }}
                  >
                    🧪 Testar WhatsApp
                  </button>
                </div>
              </>
            )
          })()}
        </section>
      </div>
        </>
      )}
    </>
  )
}
