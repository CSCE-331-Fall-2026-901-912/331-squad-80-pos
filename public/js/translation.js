// public/js/translation.js

(() => {
    // Supported languages
    const LANGUAGES = {
        en: 'English',
        es: 'Español',
        fr: 'Français',
        'zh-Hans': '简体中文',
        ja: '日本語'
    };

    // Where the selected language is saved
    const LANGUAGE_STORAGE_KEY = 'pos-language-v1';

    // Where translated text is cached
    const CACHE_STORAGE_KEY = 'pos-translation-cache-v1';

    // Load the saved language, or default to English
    let currentLanguage = localStorage.getItem(LANGUAGE_STORAGE_KEY) || 'en';

    // Prevent unsupported saved values
    if (!LANGUAGES[currentLanguage]) {
        currentLanguage = 'en';
    }

    // Load cached translations
    let translationCache = {};

    try {
        translationCache = JSON.parse(
            localStorage.getItem(CACHE_STORAGE_KEY) || '{}'
        );
    } catch {
        translationCache = {};
    }

    // Save the translation cache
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

    // Translate a single piece of text
    async function translateText(text, targetLanguage = currentLanguage) {
        if (typeof text !== 'string' || !text.trim()) {
            return text;
        }

        // No translation needed for English
        if (targetLanguage === 'en') {
            return text;
        }

        // Make sure the requested language is supported
        if (!LANGUAGES[targetLanguage]) {
            return text;
        }

        // Create a unique cache key for this text and language
        const cacheKey = `${targetLanguage}:${text}`;

        // Return an existing translation if available
        if (translationCache[cacheKey]) {
            return translationCache[cacheKey];
        }

        try {
            const response = await fetch('/api/translate', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    text: text,
                    to: targetLanguage
                })
            });

            if (!response.ok) {
                throw new Error(`Translation API returned ${response.status}`);
            }

            const data = await response.json();

            if (typeof data.translatedText !== 'string') {
                throw new Error('Invalid translation response.');
            }

            // Save the translation for future use
            translationCache[cacheKey] = data.translatedText;
            saveCache();

            return data.translatedText;

        } catch (error) {
            console.error('Translation failed:', error);

            // Preserve the original text if translation fails
            return text;
        }
    }

    // Translate all elements marked with data-i18n
    async function translatePage() {
        const elements = document.querySelectorAll('[data-i18n]');

        for (const element of elements) {
            const originalText = element.getAttribute('data-i18n');

            const translatedText = await translateText(
                originalText,
                currentLanguage
            );

            element.textContent = translatedText;
        }
    }

    // Change the selected language
    async function setLanguage(language) {
        if (!LANGUAGES[language]) {
            console.warn('Unsupported language:', language);
            return;
        }

        currentLanguage = language;

        localStorage.setItem(
            LANGUAGE_STORAGE_KEY,
            currentLanguage
        );

        await translatePage();

        // Notify other scripts that the language changed
        window.dispatchEvent(
            new CustomEvent('pos-language-changed', {
                detail: { language: currentLanguage }
            })
        );
    }

    // Make translation functions available to the rest of the POS
    window.POS_TRANSLATION = {
        languages: LANGUAGES,
        getLanguage: () => currentLanguage,
        setLanguage,
        translateText,
        translatePage
    };

    // Initialize the translation system when the page loads
    document.addEventListener('DOMContentLoaded', () => {

        // Find the language dropdown
        const languageSelector = document.getElementById(
            'language-selector'
        );

        if (languageSelector) {

            // Display the currently selected language
            languageSelector.value = currentLanguage;

            // Listen for language changes
            languageSelector.addEventListener('change', async (event) => {

                const selectedLanguage = event.target.value;

                await setLanguage(selectedLanguage);

            });
        }

        // Translate the page using the saved language
        translatePage();
    });

})();