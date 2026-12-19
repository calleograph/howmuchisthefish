/**
 * Скрипт учебной страницы (ADR-0004).
 *
 * buildSafeFormScript — страница БЕЗ захвата значений (по умолчанию): скрипт
 * не обращается к значениям полей формы, отправляет только {token, nonce, type}.
 *
 * buildCapturingFormScript — только при явно включённом
 * LandingPage.capturesCredentials: читает значения полей и отправляет их на
 * отдельный эндпоинт /t/credential, где backend немедленно шифрует их ключом
 * CREDENTIAL_ENCRYPTION_KEY. nonce одноразовый (гасится на сервере).
 */
function scriptBody(opts: {
  signedToken: string;
  nonce: string;
  eventsUrl: string;
  credentialUrl?: string;
  capture: boolean;
}): string {
  const tokenLiteral = JSON.stringify(opts.signedToken);
  const nonceLiteral = JSON.stringify(opts.nonce);
  const eventsUrl = JSON.stringify(opts.eventsUrl);
  const credentialUrl = opts.credentialUrl
    ? JSON.stringify(opts.credentialUrl)
    : 'null';

  return `
<script>
(function () {
  var TRACKING_TOKEN = ${tokenLiteral};
  var NONCE = ${nonceLiteral};
  var EVENTS_URL = ${eventsUrl};
  var CREDENTIAL_URL = ${credentialUrl};
  var CAPTURE = ${opts.capture ? 'true' : 'false'};

  function follow(data) {
    if (data && typeof data.redirectUrl === 'string' && data.redirectUrl) {
      try { window.location.replace(data.redirectUrl); } catch (e) {}
    }
  }

  function sendEvent(type, keepalive) {
    try {
      var init = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: TRACKING_TOKEN, nonce: NONCE, type: type })
      };
      if (keepalive) init.keepalive = true;
      return fetch(EVENTS_URL, init).then(function (r) { return r.json().catch(function () { return null; }); })
        .then(function (data) { return data; }).catch(function () { return null; });
    } catch (e) { return null; }
  }

  function readFields(form) {
    var fields = [];
    if (!form || !form.elements) return fields;
    for (var i = 0; i < form.elements.length; i++) {
      var el = form.elements[i];
      if (el.name && el.value && el.type !== 'submit' && el.type !== 'button') {
        fields.push({ name: el.name, value: String(el.value) });
      }
    }
    return fields;
  }

  function showThankYou(form) {
    if (form && typeof form.reset === 'function') {
      try { form.reset(); } catch (e) {}
    }
    var thankYou = document.getElementById('sap-thank-you');
    if (thankYou) thankYou.hidden = false;
  }

  sendEvent('link_clicked', false).then(follow);

  document.addEventListener('submit', function (event) {
    event.preventDefault();
    var form = event.target;
    if (!CAPTURE) {
      // Значения полей намеренно не читаются (см. safe-form-injector.ts).
      sendEvent('form_submitted', true).then(function (data) {
        showThankYou(form);
        follow(data);
      });
      return;
    }
    var fields = readFields(form);
    try {
      fetch(CREDENTIAL_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: TRACKING_TOKEN, nonce: NONCE, fields: fields }),
        keepalive: true
      }).then(function (r) { return r.json().catch(function () { return null; }); })
        .then(function (data) { showThankYou(form); follow(data); })
        .catch(function () { showThankYou(form); });
    } catch (e) { showThankYou(form); }
  }, true);
})();
</script>`;
}

export function buildSafeFormScript(
  signedToken: string,
  nonce: string,
  publicBaseUrl: string,
): string {
  return scriptBody({
    signedToken,
    nonce,
    eventsUrl: `${publicBaseUrl.replace(/\/$/, '')}/t/event`,
    capture: false,
  });
}

export function buildCapturingFormScript(
  signedToken: string,
  nonce: string,
  publicBaseUrl: string,
): string {
  return scriptBody({
    signedToken,
    nonce,
    eventsUrl: `${publicBaseUrl.replace(/\/$/, '')}/t/event`,
    credentialUrl: `${publicBaseUrl.replace(/\/$/, '')}/t/credential`,
    capture: true,
  });
}
