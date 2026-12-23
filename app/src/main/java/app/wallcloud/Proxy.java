package app.wallcloud;

import android.net.Uri;
import android.webkit.WebResourceResponse;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

/**
 * Answers /net/host/path with the data from https://host/path. Only the data hosts are permitted.
 * Answers /placefile?url=... with a placefile or its pictures.
 */
final class Proxy {
    static final String PREFIX = "/net/";
    static final String PLACEFILE = "/placefile";
    private static final Set<String> HOSTS = new HashSet<>(Arrays.asList(
            "unidata-nexrad-level2.s3.amazonaws.com",
            "unidata-nexrad-level3.s3.amazonaws.com",
            "api.weather.gov"));
    // The National Weather Service refuses requests that do not name the app.
    private static final String AGENT = "Wallcloud/1.6 (Android; unofficial Supercell Wx app)";
    private static final int CONNECT_MS = 15000;
    private static final int READ_MS = 30000;

    private Proxy() {}

    static WebResourceResponse fetch(Uri uri, Map<String, String> headers) {
        String range = null;
        for (Map.Entry<String, String> h : headers.entrySet()) {
            if (h.getKey().equalsIgnoreCase("X-Range")) range = h.getValue();
        }
        try {
            URL url = new URL("https://" + uri.toString().split(PREFIX, 2)[1]);
            if (!HOSTS.contains(url.getHost())) return reply(403, "Host Not Permitted", null);
            return load(url, range);
        } catch (IOException e) {
            return reply(502, "Network Error", null);
        }
    }

    /** The person types placefile addresses, so any HTTPS host is permitted here. */
    static WebResourceResponse fetchPlacefile(Uri uri) {
        try {
            URL url = new URL(uri.getQueryParameter("url"));
            if (!"https".equals(url.getProtocol())) return reply(403, "HTTPS Only", null);
            return load(url, null);
        } catch (IOException e) {
            return reply(502, "Network Error", null);
        }
    }

    private static WebResourceResponse load(URL url, String range) throws IOException {
        HttpURLConnection c = (HttpURLConnection) url.openConnection();
        c.setConnectTimeout(CONNECT_MS);
        c.setReadTimeout(READ_MS);
        c.setRequestProperty("User-Agent", AGENT);
        if (range != null) c.setRequestProperty("Range", range);
        int status = c.getResponseCode();
        if (status >= 300) { // HttpURLConnection already followed normal redirects
            c.disconnect();
            return reply(status >= 400 ? status : 502, "Upstream Error", null);
        }
        return reply(200, "OK", c.getInputStream());
    }

    private static WebResourceResponse reply(int status, String reason, InputStream body) {
        InputStream stream = body != null ? body : new ByteArrayInputStream(new byte[0]);
        WebResourceResponse r = new WebResourceResponse("application/octet-stream", null, stream);
        r.setStatusCodeAndReasonPhrase(status, reason);
        return r;
    }
}
