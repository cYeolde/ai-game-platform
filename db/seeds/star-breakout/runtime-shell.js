"use strict";
(() => {
    const fragment = new URLSearchParams(location.hash.slice(1));
    const session = fragment.get('session');
    const webOrigin = document.querySelector('meta[name="game-web-origin"]')?.content;
    if (!session || !webOrigin)
        return;
    const parentOrigin = URL.parse(webOrigin);
    if (!parentOrigin || parentOrigin.origin !== webOrigin || !['http:', 'https:'].includes(parentOrigin.protocol))
        return;
    const targetOrigin = parentOrigin.origin;
    function send(event) {
        window.parent.postMessage({ ...event, session }, targetOrigin);
    }
    let start;
    function defineGame(game) {
        if (start || !game || [game.init, game.update, game.render].some((callback) => typeof callback !== 'function')) {
            throw new Error('Invalid game registration');
        }
        start = async () => {
            const canvas = document.querySelector('canvas');
            const context = canvas?.getContext('2d');
            if (!canvas || !context)
                throw new Error('Canvas unavailable');
            const { width, height } = canvas;
            const images = new Map();
            const assets = await Promise.all([...document.querySelectorAll('img[data-asset-id]')].map(async (image) => {
                const { assetId, mediaType } = image.dataset;
                if (!assetId || !mediaType || images.has(assetId))
                    throw new Error('Invalid asset registration');
                images.set(assetId, image);
                await image.decode();
                return Object.freeze({ id: assetId, mediaType, width: image.naturalWidth, height: image.naturalHeight });
            }));
            let drewAsset = false;
            let reportedAsset = false;
            let drawCalls = 0;
            const draw = createDraw(context, images, () => { drewAsset = true; }, () => {
                if (++drawCalls > 2048)
                    throw new Error('Too many drawing calls');
            });
            const state = game.init(Object.freeze({ width, height, seed: 42, assets: Object.freeze(assets) }));
            function render() {
                checkState(state);
                drewAsset = false;
                drawCalls = 0;
                game.render(state, draw);
                checkState(state);
                if (drewAsset && !reportedAsset) {
                    send({ type: 'asset-drawn' });
                    reportedAsset = true;
                }
            }
            const keys = new Set();
            const justPressed = new Set();
            const pointer = { x: width / 2, y: height / 2, down: false, justPressed: false };
            const allowedKeys = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'a', 'd', 'w', 's', ' ']);
            const normalizeKey = (key) => key.length === 1 ? key.toLowerCase() : key;
            canvas.addEventListener('keydown', (event) => {
                const key = normalizeKey(event.key);
                if (!allowedKeys.has(key))
                    return;
                event.preventDefault();
                if (!keys.has(key) && !event.repeat)
                    justPressed.add(key);
                keys.add(key);
            });
            canvas.addEventListener('keyup', (event) => keys.delete(normalizeKey(event.key)));
            window.addEventListener('blur', () => {
                keys.clear();
                justPressed.clear();
                pointer.down = false;
                pointer.justPressed = false;
            });
            function locatePointer(event) {
                const rect = canvas.getBoundingClientRect();
                pointer.x = (event.clientX - rect.left) * width / rect.width;
                pointer.y = (event.clientY - rect.top) * height / rect.height;
            }
            canvas.addEventListener('pointerdown', (event) => {
                canvas.focus();
                canvas.setPointerCapture(event.pointerId);
                locatePointer(event);
                if (!pointer.down)
                    pointer.justPressed = true;
                pointer.down = true;
            });
            canvas.addEventListener('pointermove', locatePointer);
            canvas.addEventListener('pointerup', () => { pointer.down = false; });
            canvas.addEventListener('pointercancel', () => { pointer.down = false; pointer.justPressed = false; });
            canvas.addEventListener('lostpointercapture', () => { pointer.down = false; });
            render();
            canvas.focus();
            send({ type: 'ready' });
            let lastFrame = performance.now();
            function tick(now) {
                const dt = Math.min(50, Math.max(0, now - lastFrame));
                lastFrame = now;
                try {
                    const input = Object.freeze({
                        keys: Object.freeze([...keys]),
                        justPressed: Object.freeze([...justPressed]),
                        pointer: Object.freeze({ ...pointer }),
                    });
                    justPressed.clear();
                    pointer.justPressed = false;
                    const result = game.update(state, dt, input);
                    render();
                    if (result) {
                        if (result.outcome !== 'win' && result.outcome !== 'lose')
                            throw new Error('Invalid outcome');
                        const score = Number.isFinite(result.score) ? result.score : undefined;
                        const reason = typeof result.reason === 'string' ? result.reason.slice(0, 160) : undefined;
                        send({ type: 'game-over', outcome: result.outcome, score, reason });
                        return;
                    }
                    requestAnimationFrame(tick);
                }
                catch {
                    send({ type: 'runtime-error' });
                }
            }
            requestAnimationFrame(tick);
        };
    }
    Object.defineProperty(window, 'defineGame', { value: defineGame });
    document.addEventListener('DOMContentLoaded', async () => {
        try {
            if (!start)
                throw new Error('Game registration missing');
            await start();
        }
        catch {
            send({ type: 'runtime-error' });
        }
    }, { once: true });
    function checkState(state) {
        const visited = new Set();
        const pending = [state];
        let remaining = 2048;
        let textRemaining = 32_768;
        while (pending.length) {
            if (--remaining < 0)
                throw new Error('Game state is too large');
            const value = pending.pop();
            if (typeof value === 'string') {
                textRemaining -= value.length;
                if (textRemaining < 0)
                    throw new Error('Game state text is too large');
            }
            if (!value || typeof value !== 'object' || visited.has(value))
                continue;
            if (Array.isArray(value) && value.length > 128)
                throw new Error('Game state array is too large');
            visited.add(value);
            const fields = Object.values(value);
            if (pending.length + fields.length > remaining)
                throw new Error('Game state is too large');
            for (const field of fields)
                pending.push(field);
        }
    }
    function createDraw(context, images, assetDrawn, countCall) {
        function checkGeometry(...values) {
            countCall();
            if (values.some((value) => !Number.isFinite(value) || Math.abs(value) > 16_384)) {
                throw new Error('Invalid drawing coordinates');
            }
        }
        function checkColor(value) {
            if (typeof value !== 'string' || value.length > 120)
                throw new Error('Invalid drawing color');
        }
        return Object.freeze({
            clear(color) {
                countCall();
                checkColor(color);
                context.fillStyle = color;
                context.fillRect(0, 0, context.canvas.width, context.canvas.height);
            },
            rect(x, y, width, height, color) {
                checkGeometry(x, y, width, height);
                checkColor(color);
                context.fillStyle = color;
                context.fillRect(x, y, width, height);
            },
            circle(x, y, radius, color) {
                checkGeometry(x, y, radius);
                checkColor(color);
                context.fillStyle = color;
                context.beginPath();
                context.arc(x, y, radius, 0, Math.PI * 2);
                context.fill();
            },
            line(x1, y1, x2, y2, color, width = 1) {
                checkGeometry(x1, y1, x2, y2, width);
                checkColor(color);
                context.strokeStyle = color;
                context.lineWidth = width;
                context.beginPath();
                context.moveTo(x1, y1);
                context.lineTo(x2, y2);
                context.stroke();
            },
            text(value, x, y, color, size = 16) {
                checkGeometry(x, y, size);
                checkColor(color);
                if (typeof value !== 'string' && typeof value !== 'number')
                    throw new Error('Invalid drawing text');
                if (String(value).length > 512 || size < 1 || size > 256)
                    throw new Error('Invalid drawing text size');
                context.fillStyle = color;
                context.font = `600 ${size}px system-ui, sans-serif`;
                context.fillText(value, x, y);
            },
            image(id, x, y, width, height) {
                checkGeometry(x, y, width, height);
                const image = images.get(id);
                if (!image)
                    throw new Error('Unknown asset');
                if (width <= 0 || height <= 0)
                    throw new Error('Invalid drawing image dimensions');
                context.drawImage(image, x, y, width, height);
                if (x < context.canvas.width && y < context.canvas.height && x + width > 0 && y + height > 0)
                    assetDrawn();
            },
        });
    }
})();
