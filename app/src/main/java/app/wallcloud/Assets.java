package app.wallcloud;

import android.content.res.AssetManager;
import android.webkit.WebResourceResponse;

import java.io.ByteArrayInputStream;
import java.io.IOException;

/** Serves the files in assets/www. */
final class Assets {
    private Assets() {}

    static WebResourceResponse open(AssetManager assets, String path) {
        String file = path.equals("/") ? "/index.html" : path;
        try {
            return new WebResourceResponse(mime(file), "utf-8", assets.open("www" + file));
        } catch (IOException e) {
            WebResourceResponse missing =
                    new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
            missing.setStatusCodeAndReasonPhrase(404, "Not Found");
            return missing;
        }
    }

    // WebView refuses a JavaScript module that does not have a JavaScript type.
    private static String mime(String file) {
        if (file.endsWith(".html")) return "text/html";
        if (file.endsWith(".js") || file.endsWith(".mjs")) return "text/javascript";
        if (file.endsWith(".css")) return "text/css";
        if (file.endsWith(".json")) return "application/json";
        return "text/plain";
    }
}
