
// public/js/translation.js

(() => {
    const LANGUAGES = {
        en: 'English',
        es: 'Español',
        fr: 'Français',
        'zh-Hans': '简体中文',
        ja: '日本語'
    };

    const LANGUAGE_STORAGE_KEY = 'pos-language-v1';
    const CACHE_STORAGE_KEY = 'pos-translation-cache-v1';

    // Keep batches relatively small to avoid Azure request limits.
    const BATCH_SIZE = 25;
    const MAX_RETRIES = 3;

    function loadLanguage() {
        try {
            const saved = localStorage.getItem(LANGUAGE_STORAGE_KEY);
            return LANGUAGES[saved] ? saved : 'en';
        } catch {
            return 'en';
        }
    }

    let currentLanguage = loadLanguage();
    let translationVersion = 0;
    let translationCache = {};

    const pendingTranslations = new Map();

    // Serialize Azure requests so multiple scripts cannot overwhelm the API.
    let requestQueue = Promise.resolve();

    try {
        translationCache = JSON.parse(
            localStorage.getItem(CACHE_STORAGE_KEY) || '{}'
        );

        if (
            !translationCache ||
            typeof translationCache !== 'object' ||
            Array.isArray(translationCache)
        ) {
            translationCache = {};
        }
    } catch {
        translationCache = {};
    }

    function saveCache() {
        try {
            localStorage.setItem(
                CACHE_STORAGE_KEY,
                JSON.stringify(translationCache)
            );
        } catch (error) {
            console.warn('Could not save translation cache:', error);
        }
    }

    function getCacheKey(text, language) {
        return `${language}:${text}`;
    }

    function getRetryDelay(response, attempt) {
        const retryAfter = response.headers.get('Retry-After');

        if (retryAfter) {
            const seconds = Number(retryAfter);

            if (Number.isFinite(seconds) && seconds >= 0) {
                return seconds * 1000;
            }

            const retryDate = Date.parse(retryAfter);

            if (!Number.isNaN(retryDate)) {
                return Math.max(0, retryDate - Date.now());
            }
        }

        return 1000 * Math.pow(2, attempt);
    }

    function delay(milliseconds) {
        return new Promise(resolve => {
            setTimeout(resolve, milliseconds);
        });
    }

    async function sendBatch(texts, language) {
        let lastError;

        for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
            try {
                const response = await fetch('/api/translate', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({
                        texts,
                        to: language
                    })
                });

                if (response.status === 429) {
                    if (attempt === MAX_RETRIES) {
                        throw new Error(
                            'Azure translation rate limit exceeded.'
                        );
                    }

                    await delay(getRetryDelay(response, attempt));
                    continue;
                }

                if (!response.ok) {
                    throw new Error(
                        `Translation API returned ${response.status}`
                    );
                }

                const data = await response.json();

                if (
                    !Array.isArray(data.translations) ||
                    data.translations.length !== texts.length ||
                    !data.translations.every(
                        translation => typeof translation === 'string'
                    )
                ) {
                    throw new Error('Invalid batch translation response.');
                }

                return data.translations;

            } catch (error) {
                lastError = error;

                if (attempt === MAX_RETRIES) {
                    break;
                }

                // Retry only rate-limit errors.
                if (
                    !String(error.message).includes('429') &&
                    !String(error.message).includes('rate limit')
                ) {
                    break;
                }
            }
        }

        throw lastError || new Error('Translation request failed.');
    }

    function queueBatch(texts, language) {
        const request = requestQueue.then(() =>
            sendBatch(texts, language)
        );

        // Keep the queue usable even if one request fails.
        requestQueue = request.catch(() => {});

        return request;
    }

    async function translateMissingTexts(texts, language) {
        const uniqueTexts = [...new Set(texts)].filter(
            text => typeof text === 'string' && text.trim().length > 0
        );

        const missingTexts = uniqueTexts.filter(text => {
            const key = getCacheKey(text, language);

            return !Object.prototype.hasOwnProperty.call(
                translationCache,
                key
            );
        });

        // Translate missing strings in sequential batches.
        for (
            let index = 0;
            index < missingTexts.length;
            index += BATCH_SIZE
        ) {
            const batch = missingTexts.slice(
                index,
                index + BATCH_SIZE
            );

            try {
                const translations = await queueBatch(batch, language);

                batch.forEach((original, i) => {
                    translationCache[getCacheKey(original, language)] =
                        translations[i];
                });

                saveCache();

            } catch (error) {
                console.error('Batch translation failed:', error);
            }
        }

        const results = new Map();

        uniqueTexts.forEach(original => {
            const key = getCacheKey(original, language);

            results.set(
                original,
                Object.prototype.hasOwnProperty.call(
                    translationCache,
                    key
                )
                    ? translationCache[key]
                    : original
            );
        });

        return results;
    }

    async function translateText(text, targetLanguage = currentLanguage) {
        if (typeof text !== 'string' || !text.trim()) {
            return text;
        }

        if (targetLanguage === 'en') {
            return text;
        }

        if (!LANGUAGES[targetLanguage]) {
            return text;
        }

        const cacheKey = getCacheKey(text, targetLanguage);

        if (
            Object.prototype.hasOwnProperty.call(
                translationCache,
                cacheKey
            )
        ) {
            return translationCache[cacheKey];
        }

        if (pendingTranslations.has(cacheKey)) {
            return pendingTranslations.get(cacheKey);
        }

        const request = (async () => {
            try {
                const results = await translateMissingTexts(
                    [text],
                    targetLanguage
                );

                return results.get(text) || text;

            } catch (error) {
                console.error(
                    `Translation failed for "${text}":`,
                    error
                );

                return text;

            } finally {
                pendingTranslations.delete(cacheKey);
            }
        })();

        pendingTranslations.set(cacheKey, request);

        return request;
    }

    // Change only the text belonging to the marked element.
    // This preserves nested buttons, icons, badges, and other HTML.
    function setTranslatedText(element, translatedText) {
        const childElements = Array.from(element.children);

        if (childElements.length === 0) {
            element.textContent = translatedText;
            return;
        }

        const directTextNodes = Array.from(element.childNodes).filter(
            node => node.nodeType === Node.TEXT_NODE
        );

        if (directTextNodes.length > 0) {
            directTextNodes[0].textContent = translatedText;

            directTextNodes.slice(1).forEach(node => {
                node.textContent = '';
            });

            return;
        }

        console.warn(
            'Skipped text replacement to preserve nested HTML:',
            element
        );
    }

    function collectMarkedElements(root) {
        const selector = [
            '[data-i18n]',
            '[data-i18n-placeholder]',
            '[data-i18n-aria-label]',
            '[data-i18n-title]',
            '[data-i18n-alt]'
        ].join(', ');

        const elements = [];

        if (root instanceof Element && root.matches(selector)) {
            elements.push(root);
        }

        if (root.querySelectorAll) {
            elements.push(...root.querySelectorAll(selector));
        }

        return elements;
    }

    async function translatePage(root = document) {
        const language = currentLanguage;
        const version = translationVersion;

        document.documentElement.lang = language;

        const elements = collectMarkedElements(root);

        console.log(
            `Translating ${elements.length} marked elements into ${language}.`
        );

        // Collect every original text and attribute value first.
        const allTexts = [];

        elements.forEach(element => {
            // IMPORTANT:
            // Only process visible text when data-i18n actually exists.
            // Attribute-only elements must never have their text replaced.
            if (element.hasAttribute('data-i18n')) {
                allTexts.push(
                    element.getAttribute('data-i18n')
                );
            }

            const attributes = [
                'placeholder',
                'aria-label',
                'title',
                'alt'
            ];

            attributes.forEach(attribute => {
                const sourceAttribute = `data-i18n-${attribute}`;

                if (element.hasAttribute(sourceAttribute)) {
                    allTexts.push(
                        element.getAttribute(sourceAttribute)
                    );
                }
            });
        });

        let translations = new Map();

        if (language !== 'en') {
            translations = await translateMissingTexts(
                allTexts,
                language
            );
        }

        // A newer language selection may have happened while waiting.
        if (version !== translationVersion) {
            return;
        }

        // Apply translations to the page.
        elements.forEach(element => {
            if (element.hasAttribute('data-i18n')) {
                const originalText = element.getAttribute('data-i18n');

                const translatedText = language === 'en'
                    ? originalText
                    : translations.get(originalText) || originalText;

                setTranslatedText(element, translatedText);
            }

            const attributes = [
                'placeholder',
                'aria-label',
                'title',
                'alt'
            ];

            attributes.forEach(attribute => {
                const sourceAttribute = `data-i18n-${attribute}`;

                if (!element.hasAttribute(sourceAttribute)) {
                    return;
                }

                const originalValue =
                    element.getAttribute(sourceAttribute);

                const translatedValue = language === 'en'
                    ? originalValue
                    : translations.get(originalValue) || originalValue;

                element.setAttribute(attribute, translatedValue);
            });
        });

        if (version !== translationVersion) {
            return;
        }

        window.dispatchEvent(
            new CustomEvent('pos-language-changed', {
                detail: { language }
            })
        );
    }

    async function setLanguage(language) {
        if (!LANGUAGES[language]) {
            console.warn('Unsupported language:', language);
            return;
        }

        currentLanguage = language;
        translationVersion++;

        try {
            localStorage.setItem(
                LANGUAGE_STORAGE_KEY,
                currentLanguage
            );
        } catch (error) {
            console.warn(
                'Could not save language preference:',
                error
            );
        }

        const selector = document.getElementById('language-selector');

        if (selector) {
            selector.value = currentLanguage;
        }

        document.documentElement.lang = currentLanguage;

        await translatePage();
    }

    window.POS_TRANSLATION = {
        languages: LANGUAGES,
        getLanguage: () => currentLanguage,
        setLanguage,
        translateText,
        translatePage
    };

    document.addEventListener('DOMContentLoaded', async () => {
        const selector = document.getElementById('language-selector');

        if (selector) {
            selector.value = currentLanguage;

            selector.addEventListener('change', event => {
                setLanguage(event.target.value);
            });
        }

        document.documentElement.lang = currentLanguage;

        await translatePage();
    });

})();
