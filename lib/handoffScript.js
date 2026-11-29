/* global window, document, atob, DataTransfer, File, DragEvent, HTMLTextAreaElement, Event */
export function handoffFailureReason(reason) {
    return ['attachment', 'text', 'send-control', 'verification', 'no-page', 'sign-in-timeout',
        'page-changed', 'browser-closed', 'invalid-drop', 'error'].includes(reason) ? reason : 'error';
}

export function handoffScript(payload, transport) {
    // This function runs in the website, where browser timers and DOM APIs apply.
    return `(${function (request, transport) {
        const token = {id: request.id, generation: request.generation, cancelled: false, clicked: false};
        if (window.__andromedaHandoff)
            window.__andromedaHandoff.cancelled = true;
        window.__andromedaHandoff = token;
        const live = () => window.__andromedaHandoff === token && !token.cancelled;
        const report = (stage, detail = {}) => {
            if (!live())
                return;
            const message = {id: request.id, generation: request.generation, stage, ...detail};
            if (transport === 'queue')
                (window.__andromedaHandoffQueue ??= []).push(message);
            else
                window.webkit.messageHandlers.andromedaHandoff.postMessage(message);
        };
        const pause = () => new Promise(resolve => window.setTimeout(resolve, 100));
        const waitFor = async (predicate, ms) => {
            const deadline = Date.now() + ms;
            do {
                if (!live())
                    return null;
                const result = predicate();
                if (result)
                    return result;
                await pause();
            } while (Date.now() < deadline);
            return null;
        };
        const visible = e => e && e.getBoundingClientRect().width > 4 && e.getBoundingClientRect().height > 4 &&
            !e.closest('[inert], [aria-hidden="true"]');
        const selectors = ['[data-testid="chat-input"]', '#prompt-textarea', 'rich-textarea [contenteditable="true"]',
            '[data-lexical-editor="true"][contenteditable="true"]',
            '[data-testid*="composer"] textarea', '[data-testid*="composer"] [contenteditable="true"]',
            'form textarea', 'form [contenteditable="true"]', 'main textarea',
            'main [contenteditable="true"]', 'textarea', '[contenteditable="true"]'];
        const composer = () => {
            for (const selector of selectors) {
                const candidates = [...document.querySelectorAll(selector)].filter(e => visible(e) && !e.closest('#static-composer') &&
                    !e.disabled && !e.readOnly && (e.isContentEditable || e.tabIndex >= 0) &&
                    !e.classList.contains('ql-clipboard') && !/search/i.test(
                        `${e.getAttribute('aria-label') ?? ''} ${e.getAttribute('placeholder') ?? ''}`));
                const found = candidates.find(e => /prompt|message|ask|chat/i.test(
                    `${e.getAttribute('aria-label') ?? ''} ${e.getAttribute('placeholder') ?? ''}`)) ?? candidates[0];
                if (found)
                    return found;
            }
            return null;
        };
        const regionFor = editor => {
            const form = editor.closest('form');
            if (form)
                return form;
            if (editor.matches('[data-testid="chat-input"]'))
                return document.body;
            let region = editor;
            for (let i = 0; i < 6 && region.parentElement && region.parentElement !== document.body; i++)
                region = region.parentElement;
            return region;
        };
        const attachmentSelector = 'img[src^="blob:"], [data-testid*="attachment" i], [data-testid="file-thumbnail"], uploader-file-preview, .file-preview, button[aria-label^="Remove" i]';
        let editor, region, initialCount = 0;
        const dropRect = () => editor?.isConnected
            ? (region === document.body ? editor : region).getBoundingClientRect() : null;
        let previousLayout = [], layoutChanged = Date.now();
        const layoutSettled = () => {
            const rect = dropRect();
            const layout = [window.innerWidth, window.innerHeight, rect?.left, rect?.top, rect?.width, rect?.height];
            if (layout.some((value, i) => value !== previousLayout[i])) {
                previousLayout = layout;
                layoutChanged = Date.now();
            }
            return Date.now() - layoutChanged >= 300;
        };
        const settleLayout = () => waitFor(layoutSettled, 3000);
        if (transport === 'queue') {
            token.dropPoint = () => {
                const rect = live() ? dropRect() : null;
                if (!rect)
                    return null;
                const target = region === document.body ? editor : region;
                const pointAt = (box, x, y) => {
                    const left = Math.max(0, box.left), top = Math.max(0, box.top);
                    return {x: left + (Math.min(window.innerWidth, box.right) - left) * x,
                        y: top + (Math.min(window.innerHeight, box.bottom) - top) * y};
                };
                for (const box of [rect, editor.getBoundingClientRect()]) {
                    for (const [x, y] of [[0.5, 0.5], [0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]]) {
                        const point = pointAt(box, x, y);
                        const hit = document.elementFromPoint(point.x, point.y);
                        if (hit && target.contains(hit))
                            return point;
                    }
                }
                return {...pointAt(rect, 0.5, 0.5), covered: true};
            };
        }
        const count = () => {
            const current = composer();
            if (current && current !== editor) {
                editor = current;
                region = regionFor(editor);
            }
            const items = [...region.querySelectorAll(attachmentSelector)].filter(visible);
            // A preview may contain both a blob image and a Remove button. Count its
            // wrapper once, and use the largest representation on unwrapped sites.
            const previews = items.filter(e => e.matches('[data-testid*="attachment" i], [data-testid="file-thumbnail"], uploader-file-preview, .file-preview'));
            const outer = previews.filter(e => !previews.some(p => p !== e && p.contains(e)));
            const rest = items.filter(e => !outer.some(p => p.contains(e)));
            return outer.length + Math.max(rest.filter(e => e.tagName === 'IMG').length,
                rest.filter(e => e.tagName === 'BUTTON').length);
        };
        token.canRetry = (index, dropSerial) => live() && token.index === index &&
            token.dropSerial === dropSerial && count() === token.before;
        token.focus = () => { if (live()) editor?.focus(); };
        token.send = () => {
            if (!live() || token.clicked)
                return;
            if (token.attached !== request.images.length || !token.sendControl ||
                !token.sendControl.isConnected || count() < initialCount + request.images.length ||
                token.sendControl.disabled || token.sendControl.getAttribute('aria-disabled') === 'true') {
                report('failed', {reason: 'verification'});
                return;
            }
            token.clicked = true;
            token.sendControl.click();
            report('sent', {attached: token.attached});
        };
        (async () => {
            report('waiting-composer');
            editor = await waitFor(composer, 30000);
            if (!editor) {
                report('pending-composer');
                return;
            }
            region = regionFor(editor);
            editor.focus();
            initialCount = count();
            report('composer');
            let allAttached = true;
            token.attached = 0;
            for (let i = 0; i < request.images.length && live(); i++) {
                const before = count();
                const hasAttached = () => {
                    const attached = count() >= before + 1;
                    if (transport === 'queue')
                        layoutSettled();
                    return attached;
                };
                editor.focus();
                if (transport === 'queue') {
                    await settleLayout();
                    token.index = i;
                    token.before = before;
                    token.dropSerial = 1;
                    token.dropped = token.dropFailed = 0;
                }
                report('paste', {index: i, ...(transport === 'queue'
                    ? {dropSerial: token.dropSerial, ...token.dropPoint()} : {})});
                if (transport === 'queue') {
                    // Helper polling, Escape and DevTools dispatch precede the retry clock.
                    const dropped = await waitFor(() => token.dropped === token.dropSerial ||
                        token.dropFailed === token.dropSerial || hasAttached(), 30000);
                    if (!dropped) {
                        report('failed', {reason: 'error'});
                        return;
                    }
                }
                let attached = (transport !== 'queue' || token.dropFailed !== token.dropSerial) &&
                    await waitFor(hasAttached, transport === 'queue' ? 1500 : 4000);
                if (!attached && live() && transport === 'queue' && token.dropFailed !== token.dropSerial) {
                    await settleLayout();
                    const current = count();
                    attached = current >= before + 1;
                    if (!attached && live() && current === before) {
                        token.dropSerial++;
                        report('paste', {index: i, retry: 1, dropSerial: token.dropSerial, ...token.dropPoint()});
                        const dropped = await waitFor(() => token.dropped === token.dropSerial ||
                            token.dropFailed === token.dropSerial || hasAttached(), 30000);
                        attached = hasAttached() || dropped && token.dropFailed !== token.dropSerial &&
                            await waitFor(hasAttached, 2500);
                    }
                }
                if (!attached && live()) {
                    // A delayed trusted retry and its acknowledgement must expire before fallback.
                    if (transport === 'queue')
                        token.dropSerial++;
                    const bytes = Uint8Array.from(atob(request.images[i]), c => c.charCodeAt(0));
                    const transfer = new DataTransfer();
                    transfer.items.add(new File([bytes], `selection-${i + 1}.png`, {type: 'image/png'}));
                    const target = region === document.body ? editor : region;
                    for (const type of ['dragenter', 'dragover', 'drop'])
                        target.dispatchEvent(new DragEvent(type, {dataTransfer: transfer, bubbles: true, cancelable: true}));
                    report('drop', {index: i});
                    attached = await waitFor(() => count() >= before + 1, 4000);
                }
                if (attached) {
                    token.attached++;
                    report('attached', {index: i, attached: token.attached});
                } else {
                    allAttached = false;
                    report('attachment-failed', {index: i});
                }
            }
            if (!live())
                return;
            editor.focus();
            const textInserted = document.execCommand('insertText', false, request.text);
            if (!textInserted && editor instanceof HTMLTextAreaElement) {
                Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(editor, request.text);
                editor.dispatchEvent(new Event('input', {bubbles: true}));
            }
            const text = editor instanceof HTMLTextAreaElement ? editor.value : editor.innerText;
            report('text', {attached: token.attached});
            if (!allAttached || !text.includes(request.text)) {
                report('failed', {reason: allAttached ? 'text' : 'attachment', attached: token.attached});
                return;
            }
            token.sendControl = await waitFor(() => [...region.querySelectorAll(region === document.body
                ? '[data-testid="chat-input-send"]'
                : 'button[aria-label^="Send" i], [role="button"][aria-label^="Send" i], [data-testid="send-button"], [data-testid="chat-input-send"], #composer-submit-button')]
                .find(e => visible(e) && !e.disabled && e.getAttribute('aria-disabled') !== 'true'), 60000);
            if (!token.sendControl) {
                report('failed', {reason: 'send-control', attached: token.attached});
                return;
            }
            report('send', {attached: token.attached});
        })().catch(() => report('failed', {reason: 'error'}));
    }.toString()})(${JSON.stringify(payload)}, ${JSON.stringify(transport)});`;
}
