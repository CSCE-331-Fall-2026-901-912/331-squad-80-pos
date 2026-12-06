(() => {
    const opener = document.querySelector('#assistant-open');
    const dialog = document.querySelector('#assistant-dialog');
    const form = document.querySelector('#assistant-form');
    const input = document.querySelector('#assistant-message');
    const send = document.querySelector('#assistant-send');
    const log = document.querySelector('#assistant-log');
    const status = document.querySelector('#assistant-status');
    let history = [];
    let pending;

    function appendMessage(speaker, text, language) {
        const line = document.createElement('p');
        const label = document.createElement('strong');
        label.lang = 'en';
        label.textContent = speaker + ': ';

        const message = document.createElement('span');
        message.lang = language;
        message.textContent = text;
        line.append(label, message);

        const followLatest = log.scrollHeight - log.scrollTop - log.clientHeight < 24;
        log.append(line);
        if (followLatest) log.scrollTop = log.scrollHeight;
    }

    opener.hidden = false;
    opener.addEventListener('click', () => dialog.showModal());
    document.querySelector('#assistant-close').addEventListener('click', () => dialog.close());

    dialog.addEventListener('close', () => {
        pending?.abort();
        pending = undefined;
        history = [];
        form.reset();
        send.removeAttribute('aria-disabled');
        log.replaceChildren();
        status.textContent = '';
        opener.focus();
    });

    form.addEventListener('submit', async event => {
        event.preventDefault();
        const message = input.value.trim();

        if (pending) return;
        if (!message) {
            status.textContent = 'Enter a question to send.';
            input.focus();
            return;
        }

        const language = document.documentElement.lang || 'en';
        const request = new AbortController();
        pending = request;
        send.setAttribute('aria-disabled', 'true');
        status.textContent = 'Getting a reply…';

        try {
            const response = await fetch('/api/kiosk/assistant', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                signal: request.signal,
                body: JSON.stringify({ message, history, language })
            });

            const result = await response.json();
            if (pending !== request || !dialog.open) return;

            if (!response.ok) {
                const retry = Number(response.headers.get('Retry-After'));
                status.textContent = retry > 0
                    ? 'The assistant is busy. Try again in ' + retry + ' seconds.'
                    : result.error || 'The assistant could not reply. Please try again.';
                return;
            }

            appendMessage('You', message, language);
            appendMessage('Assistant', result.reply, result.language);
            history = [
                ...history,
                { role: 'user', text: message },
                { role: 'model', text: result.reply }
            ].slice(-6);

            if (input.value.trim() === message) input.value = '';
            status.textContent = '';
        } catch {
            if (pending === request && dialog.open) {
                status.textContent = 'The assistant could not reply. Please try again.';
            }
        } finally {
            if (pending === request) {
                pending = undefined;
                send.removeAttribute('aria-disabled');
            }
        }
    });
})();