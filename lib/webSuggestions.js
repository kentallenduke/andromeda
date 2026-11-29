import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

export const SEARCH_ENGINES = {
    duckduckgo: {
        name: 'DuckDuckGo',
        searchUrl: 'https://duckduckgo.com/?q=',
        suggestUrl: 'https://duckduckgo.com/ac/?type=list&q=',
    },
    google: {
        name: 'Google',
        searchUrl: 'https://www.google.com/search?q=',
        suggestUrl: 'https://suggestqueries.google.com/complete/search?client=firefox&q=',
    },
};

export class WebSuggestions {
    constructor() {
        this._session = null;
    }

    async search(query, cancellable, engine = 'duckduckgo') {
        if (Array.from(query.trim()).length < 2 || cancellable.is_cancelled())
            return [];

        try {
            if (!this._session) {
                this._session = new Soup.Session({timeout: 3, user_agent: 'Mozilla/5.0'});
                this._session.remove_feature_by_type(Soup.CookieJar.$gtype);
                this._session.remove_feature_by_type(Soup.Cache.$gtype);
            }
            const session = this._session;
            const {suggestUrl} = Object.hasOwn(SEARCH_ENGINES, engine)
                ? SEARCH_ENGINES[engine] : SEARCH_ENGINES.duckduckgo;
            const message = Soup.Message.new('GET',
                `${suggestUrl}${encodeURIComponent(query)}`);
            message.get_request_headers().replace('Cache-Control', 'no-store');
            const bytes = await new Promise((resolve, reject) => {
                session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancellable, (_session, result) => {
                    try {
                        resolve(session.send_and_read_finish(result));
                    } catch (error) {
                        reject(error);
                    }
                });
            });
            if (cancellable.is_cancelled() || this._session !== session || message.get_status() !== Soup.Status.OK)
                return [];

            const [, params] = message.get_response_headers().get_content_type();
            const charset = params?.charset ?? 'UTF-8';
            const [utf8] = GLib.convert(bytes.get_data(), 'UTF-8', charset);
            const reply = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(utf8));
            if (!Array.isArray(reply) || reply[0] !== query || !Array.isArray(reply[1]))
                return [];
            const seen = new Set([query.trim().toLowerCase()]);
            const suggestions = [];
            for (const value of reply[1]) {
                if (typeof value !== 'string')
                    continue;
                const suggestion = value.trim();
                const key = suggestion.toLowerCase();
                if (!suggestion || /[\p{Cc}\p{Cs}]/u.test(suggestion) || seen.has(key))
                    continue;
                seen.add(key);
                suggestions.push(suggestion);
                if (suggestions.length === 5)
                    break;
            }
            return suggestions;
        } catch {
            // Network and malformed replies are silent; errors can contain the query URI.
            return [];
        }
    }

    destroy() {
        this._session?.abort();
        this._session = null;
    }
}
