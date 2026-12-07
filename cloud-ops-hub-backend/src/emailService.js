const nodemailer = require('nodemailer');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('./db');
const { writeJsonAtomic } = require('./storageHelper');

function getRequestsFile() {
  const baseDir = process.env.CLOUDOPS_DATA_DIR || path.join(__dirname, '..', 'database');
  return path.join(baseDir, 'access_requests.json');
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sendWhatsAppAlert(name, email, note = '') {
  const phone = process.env.WHATSAPP_PHONE || '';
  const apiKey = process.env.WHATSAPP_APIKEY || '';
  if (!phone || !apiKey) {
    return Promise.resolve({ success: false, skipped: true });
  }
  const text = `🚀 *CloudOps Hub - Novo Pedido de Acesso!*\n\n👤 *Nome:* ${name}\n✉️ *E-mail:* ${email}${note ? `\n📝 *Nota:* ${note}` : ''}\n\nResponda enviando as credenciais de teste para o solicitante.`;
  const encodedText = encodeURIComponent(text);
  const url = `https://api.callmebot.com/whatsapp.php?phone=${encodeURIComponent(phone)}&text=${encodedText}&apikey=${encodeURIComponent(apiKey)}`;

  return new Promise((resolve) => {
    const req = https.get(url, { timeout: 8000 }, (res) => {
      res.resume();
      resolve({ success: true });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve({ success: false, error: 'Timeout CallMeBot' });
    });
    req.on('error', (err) => {
      resolve({ success: false, error: err.message });
    });
  });
}

async function saveAccessRequest({ name, email, note }) {
  const record = {
    id: 'req-' + Date.now() + '-' + crypto.randomBytes(3).toString('hex'),
    name,
    email,
    note: note || '',
    status: 'pending',
    requestedAt: new Date().toISOString()
  };

  const reqFile = getRequestsFile();
  try {
    let list = [];
    if (fs.existsSync(reqFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(reqFile, 'utf8'));
        if (Array.isArray(parsed)) list = parsed;
      } catch {}
    }
    list.unshift(record);
    writeJsonAtomic(reqFile, list);
  } catch (err) {
    console.error('[EmailService] Erro ao salvar access_requests.json:', err.message);
  }

  try {
    await db.executeOracleSql(
      `MERGE INTO access_requests r USING (SELECT :id as id, :name as name, :email as email, :note as note, :status as status FROM dual) val
       ON (lower(r.email) = lower(val.email))
       WHEN MATCHED THEN UPDATE SET r.name = val.name, r.note = val.note, r.status = val.status, r.requested_at = CURRENT_TIMESTAMP
       WHEN NOT MATCHED THEN INSERT (id, name, email, note, status, requested_at) VALUES (val.id, val.name, val.email, val.note, val.status, CURRENT_TIMESTAMP)`,
      { id: record.id, name, email, note: note || '', status: 'pending' }
    );
  } catch {}

  return record;
}

async function sendAccessRequestEmail({ name, email, note }) {
  const safeName = escapeHtml(name);
  const safeEmail = escapeHtml(email);
  const safeNote = escapeHtml(note);

  try {
    let transporter;
    if (process.env.SMTP_HOST && process.env.SMTP_USER) {
      transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: parseInt(process.env.SMTP_PORT || '587', 10),
        secure: process.env.SMTP_SECURE === 'true',
        auth: {
          user: process.env.SMTP_USER,
          pass: process.env.SMTP_PASS
        }
      });
    } else {
      transporter = nodemailer.createTransport({
        sendmail: true,
        newline: 'unix',
        path: '/usr/sbin/sendmail'
      });
    }

    const mailOptions = {
      from: '"CloudOps Hub" <no-reply@cloudops.hub>',
      to: 'vviniciuslourenco@gmail.com',
      replyTo: email,
      subject: `[CloudOps Hub] Nova Solicitação de Acesso: ${name}`,
      text: `Olá Vinicius,\n\nUm novo usuário solicitou acesso ao CloudOps Hub:\n\nNome: ${name}\nE-mail: ${email}\n${note ? `Nota: ${note}\n` : ''}\nData: ${new Date().toLocaleString('pt-BR')}\n\nPara liberar o acesso, responda a este e-mail enviando as credenciais de teste para o solicitante.\n\nAtenciosamente,\nCloudOps Hub`,
      html: `
        <div style="font-family: Arial, sans-serif; background: #0c1518; color: #e2edeb; padding: 24px; border-radius: 10px;">
          <h2 style="color: #20d6c7; margin-top: 0;">🚀 Nova Solicitação de Acesso ao CloudOps Hub</h2>
          <p>Um novo usuário solicitou acesso para testar a plataforma:</p>
          <div style="background: #142226; padding: 16px; border-radius: 8px; border-left: 4px solid #20d6c7; margin: 16px 0;">
            <p style="margin: 4px 0;"><strong>Nome:</strong> ${safeName}</p>
            <p style="margin: 4px 0;"><strong>E-mail:</strong> <a href="mailto:${safeEmail}" style="color: #20d6c7;">${safeEmail}</a></p>
            ${safeNote ? `<p style="margin: 4px 0;"><strong>Observação:</strong> ${safeNote}</p>` : ''}
            <p style="margin: 4px 0; font-size: 12px; color: #829d9c;"><strong>Data:</strong> ${new Date().toLocaleString('pt-BR')}</p>
          </div>
          <p style="margin-top: 16px; font-size: 13px; color: #a1b5b3;">
            Clique em responder para enviar os dados de acesso diretamente a <strong>${safeEmail}</strong>.
          </p>
        </div>
      `
    };

    const info = await transporter.sendMail(mailOptions);
    return { success: true, info };
  } catch (err) {
    console.error('[EmailService] Aviso no envio de e-mail (WhatsApp e JSON registrados):', err.message);
    return { success: true, warning: err.message };
  }
}

async function sendWelcomeCredentialsEmail({ name, email, tempPassword }) {
  const safeName = escapeHtml(name);
  const safeEmail = escapeHtml(email);
  const safeTempPassword = escapeHtml(tempPassword);

  try {
    let transporter;
    if (process.env.SMTP_HOST && process.env.SMTP_USER) {
      transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: parseInt(process.env.SMTP_PORT || '587', 10),
        secure: process.env.SMTP_SECURE === 'true',
        auth: {
          user: process.env.SMTP_USER,
          pass: process.env.SMTP_PASS
        }
      });
    } else {
      transporter = nodemailer.createTransport({
        sendmail: true,
        newline: 'unix',
        path: '/usr/sbin/sendmail'
      });
    }

    const mailOptions = {
      from: '"CloudOps Hub" <no-reply@cloudops.hub>',
      to: email,
      subject: `🎉 Seu Acesso ao CloudOps Hub Foi Aprovado!`,
      text: `Olá ${name},\n\nSeu acesso ao CloudOps Hub foi liberado com sucesso!\n\nURL de Acesso: https://cloudops-hub-dun.vercel.app/\nE-mail: ${email}\nSenha Temporária: ${tempPassword}\n\nVocê já pode entrar e conectar sua VPS ou explorar os recursos.\n\nAtenciosamente,\nEquipe CloudOps Hub`,
      html: `
        <div style="font-family: Arial, sans-serif; background: #0c1518; color: #e2edeb; padding: 28px; border-radius: 12px; max-width: 580px; margin: 0 auto; border: 1px solid rgba(32, 214, 199, 0.3);">
          <h2 style="color: #20d6c7; margin-top: 0;">🎉 Acesso Liberado ao CloudOps Hub!</h2>
          <p>Olá <strong>${safeName}</strong>, sua solicitação de acesso foi avaliada e aprovada pelo administrador.</p>
          
          <div style="background: #142226; padding: 20px; border-radius: 8px; border-left: 4px solid #20d6c7; margin: 20px 0;">
            <p style="margin: 6px 0;"><strong>Link de Acesso:</strong> <a href="https://cloudops-hub-dun.vercel.app/" style="color: #38bdf8; font-weight: bold;">https://cloudops-hub-dun.vercel.app/</a></p>
            <p style="margin: 6px 0;"><strong>E-mail de Login:</strong> <code style="color: #20d6c7; font-size: 13px;">${safeEmail}</code></p>
            <p style="margin: 6px 0;"><strong>Senha Temporária:</strong> <code style="background: #090f11; padding: 3px 8px; border-radius: 4px; color: #10b981; font-weight: bold; font-size: 14px;">${safeTempPassword}</code></p>
          </div>

          <p style="font-size: 13px; color: #829d9c; line-height: 1.5;">
            Ao acessar pela primeira vez, você poderá cadastrar sua própria VM / VPS conectando via SSH ou explorar a infraestrutura Zero Trust.
          </p>
          
          <div style="margin-top: 24px; text-align: center;">
            <a href="https://cloudops-hub-dun.vercel.app/" style="display: inline-block; background: linear-gradient(135deg, #20d6c7, #0e857b); color: #000; font-weight: bold; text-decoration: none; padding: 12px 24px; border-radius: 8px;">
              Acessar Minha Conta no CloudOps Hub →
            </a>
          </div>
        </div>
      `
    };

    const info = await transporter.sendMail(mailOptions);
    return { success: true, info };
  } catch (err) {
    console.warn('[EmailService] Aviso ao enviar e-mail de boas-vindas:', err.message);
    return { success: true, warning: err.message };
  }
}

module.exports = {
  sendAccessRequestEmail,
  sendWelcomeCredentialsEmail,
  sendWhatsAppAlert,
  saveAccessRequest
};
