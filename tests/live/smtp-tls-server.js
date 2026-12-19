'use strict';
/**
 * Мини-сервер SMTP с STARTTLS для живой проверки TLS-доставки (тесты/стенд).
 * Слушает:
 *   SMTP_PORT (587)   — сертификат, подписанный тестовым CA (доверенный backend);
 *   SMTP_PORT_ALT (588) — самоподписанный сертификат (backend должен отклонять).
 * Сохраняет принятые письма в OUT_DIR/messages-<port>.eml и факт TLS в accepted.log.
 */
const fs = require('fs');
const net = require('net');
const tls = require('tls');
const path = require('path');

const OUT_DIR = process.env.OUT_DIR || '/data';
const CERT = process.env.TLS_CERT || '/certs/server.crt';
const KEY = process.env.TLS_KEY || '/certs/server.key';
const CERT_ALT = process.env.TLS_CERT_ALT || '/certs/untrusted.crt';
const KEY_ALT = process.env.TLS_KEY_ALT || '/certs/untrusted.key';

fs.mkdirSync(OUT_DIR, { recursive: true });

function makeContext(cert, key) {
  return tls.createSecureContext({ cert: fs.readFileSync(cert), key: fs.readFileSync(key) });
}

function startSmtp(port, secureContext) {
  net.createServer((rawSocket) => {
    let socket = rawSocket;
    let buffer = '';
    let inData = false;
    let data = '';
    let usedTls = false;
    let rcpt = '';

    const write = (line) => {
      try {
        socket.write(line);
      } catch {
        /* соединение закрыто */
      }
    };

    const attach = (sock) => {
      socket = sock;
      socket.on('error', () => undefined);
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        process();
      });
    };

    const process = () => {
      while (true) {
        if (inData) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end === -1) return;
          data += buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          inData = false;
          fs.appendFileSync(path.join(OUT_DIR, `messages-${port}.eml`), `\n=== RCPT ${rcpt} ===\n${data}\n`);
          fs.appendFileSync(
            path.join(OUT_DIR, 'accepted.log'),
            `${JSON.stringify({ port, tls: usedTls, rcpt, ts: new Date().toISOString() })}\n`,
          );
          data = '';
          write('250 2.0.0 OK queued\r\n');
          continue;
        }
        const idx = buffer.indexOf('\r\n');
        if (idx === -1) return;
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === 'EHLO' || cmd === 'HELO') {
          write(`250-smtp-tls\r\n250-STARTTLS\r\n250 SIZE 10485760\r\n`);
        } else if (cmd === 'STAR') {
          if (usedTls) {
            write('454 TLS already active\r\n');
            continue;
          }
          write('220 2.0.0 Ready to start TLS\r\n');
          socket.removeAllListeners('data');
          const plain = socket;
          plain.removeAllListeners('data');
          const tlsSocket = new tls.TLSSocket(plain, {
            isServer: true,
            secureContext,
          });
          usedTls = true;
          buffer = '';
          attach(tlsSocket);
          return;
        } else if (cmd === 'MAIL') {
          write('250 2.1.0 OK\r\n');
        } else if (cmd === 'RCPT') {
          rcpt = line;
          write('250 2.1.5 OK\r\n');
        } else if (cmd === 'DATA') {
          inData = true;
          data = '';
          write('354 End data with <CR><LF>.<CR><LF>\r\n');
        } else if (cmd === 'QUIT') {
          write('221 2.0.0 Bye\r\n');
          socket.end();
          return;
        } else if (cmd === 'RSET' || cmd === 'NOOP') {
          write('250 OK\r\n');
        } else {
          write('250 OK\r\n');
        }
      }
    };

    attach(rawSocket);
    write('220 smtp-tls ESMTP ready\r\n');
  }).listen(port, '0.0.0.0', () => {
    console.log(`SMTP TLS server on :${port}`);
  });
}

startSmtp(Number(process.env.SMTP_PORT || 587), makeContext(CERT, KEY));
startSmtp(Number(process.env.SMTP_PORT_ALT || 588), makeContext(CERT_ALT, KEY_ALT));
