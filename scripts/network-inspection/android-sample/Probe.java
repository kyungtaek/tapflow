package dev.tapflow.inspection;

import android.app.Activity;
import android.graphics.Insets;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowInsets;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

public final class Probe extends Activity {
    private int sequence;

    @Override public void onCreate(Bundle savedState) {
        super.onCreate(savedState);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            layout.setOnApplyWindowInsetsListener((view, insets) -> {
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return insets;
            });
        }
        Button send = new Button(this);
        send.setText("Send HTTPS request");
        TextView result = new TextView(this);
        layout.addView(send);
        layout.addView(result);
        setContentView(layout);
        send.setOnClickListener(v -> {
            int request = ++sequence;
            send.setEnabled(false);
            new Thread(() -> {
                HttpURLConnection connection = null;
                String summary;
                try {
                    URL url = new URL("https://jsonplaceholder.typicode.com/todos/" + (1 + (request - 1) % 3));
                    connection = (HttpURLConnection) url.openConnection();
                    connection.setUseCaches(false);
                    connection.setConnectTimeout(10000);
                    connection.setReadTimeout(10000);
                    connection.setRequestProperty("Connection", "close");
                    int status = connection.getResponseCode();
                    try (InputStream body = connection.getInputStream()) {
                        byte[] buffer = new byte[512];
                        while (body.read(buffer) != -1) { /* Finish the response. */ }
                    }
                    summary = "GET " + url.getPath() + " · HTTP " + status;
                } catch (Exception e) {
                    summary = "Request failed: " + e.getClass().getSimpleName();
                } finally {
                    if (connection != null) connection.disconnect();
                }
                String text = summary;
                runOnUiThread(() -> { result.setText(text); send.setEnabled(true); });
            }).start();
        });
    }
}
