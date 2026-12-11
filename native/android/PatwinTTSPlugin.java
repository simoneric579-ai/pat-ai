package com.patwin.ai;

import android.os.Handler;
import android.os.Bundle;
import android.media.AudioAttributes;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import java.util.Locale;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "PatwinTTS")
public class PatwinTTSPlugin extends Plugin implements TextToSpeech.OnInitListener {
    private TextToSpeech engine;
    private volatile boolean ready = false;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Map<String, PluginCall> pending = new HashMap<>();

    @Override public void load() {
        engine = new TextToSpeech(getContext(), this);
    }

    @Override public void onInit(int status) {
        ready = status == TextToSpeech.SUCCESS;
        if (ready && engine != null) {
            engine.setAudioAttributes(new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build());
            engine.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                @Override public void onStart(String id) { handler.post(() -> { /* playback has actually started */ }); }
                @Override public void onDone(String id) { finish(id, true, null); }
                @Override public void onError(String id) { finish(id, false, "Android speech engine failed while speaking."); }
                @Override public void onError(String id, int errorCode) { finish(id, false, "Android speech engine error code: " + errorCode); }
                @Override public void onStop(String id, boolean interrupted) { finish(id, false, "Speech stopped."); }
            });
        }
    }

    private synchronized void finish(String id, boolean ok, String error) {
        PluginCall call = pending.remove(id);
        if (call != null) {
            if (ok) call.resolve();
            else call.reject(error == null ? "Speech failed." : error);
        }
    }

    @PluginMethod public void speak(PluginCall call) {
        String text = call.getString("text", "");
        if (text.trim().isEmpty()) {
            call.reject("No text to speak.");
            return;
        }
        String lang = call.getString("lang", "en-GB");
        double rate = call.getDouble("rate", 0.90);
        double pitch = call.getDouble("pitch", 0.78);
        handler.post(() -> speakWhenReady(call, text, lang, rate, pitch, 0));
    }

    private void speakWhenReady(PluginCall call, String text, String lang, double rate, double pitch, int attempt) {
        if (!ready || engine == null) {
            if (attempt < 50) {
                handler.postDelayed(() -> speakWhenReady(call, text, lang, rate, pitch, attempt + 1), 100);
            } else {
                call.reject("Android Text-to-Speech did not become ready. Check that Speech Services by Google is enabled and has an English voice installed.");
            }
            return;
        }
        try {
            Locale locale = Locale.forLanguageTag(lang);
            int languageResult = engine.setLanguage(locale);
            if (languageResult == TextToSpeech.LANG_MISSING_DATA || languageResult == TextToSpeech.LANG_NOT_SUPPORTED) {
                call.reject("English voice data is missing. Install an English voice in Android Text-to-Speech settings.");
                return;
            }
            engine.setSpeechRate((float)Math.max(0.5, Math.min(1.5, rate)));
            engine.setPitch((float)Math.max(0.5, Math.min(1.5, pitch)));
            String id = UUID.randomUUID().toString();
            synchronized (this) { pending.put(id, call); }
            Bundle speechParams = new Bundle();
            speechParams.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 1.0f);
            int result = engine.speak(text, TextToSpeech.QUEUE_FLUSH, speechParams, id);
            if (result == TextToSpeech.ERROR) {
                synchronized (this) { pending.remove(id); }
                call.reject("Android Text-to-Speech could not start. Check the installed speech engine.");
            } else {
                // Avoid leaving the app stuck on "Eric is speaking" if Android
                // never sends an utterance completion or error callback.
                long timeoutMs = Math.max(8000L, Math.min(60000L, text.length() * 120L));
                handler.postDelayed(() -> finish(id, false,
                    "Android speech did not report completion. Check media volume and the selected speech engine."), timeoutMs);
            }
        } catch (Exception ex) {
            call.reject("Android voice error: " + ex.getMessage());
        }
    }

    @PluginMethod public void stop(PluginCall call) {
        if (engine != null) engine.stop();
        synchronized (this) {
            for (PluginCall pendingCall : pending.values()) pendingCall.reject("Speech stopped.");
            pending.clear();
        }
        call.resolve();
    }

    @Override protected void handleOnDestroy() {
        ready = false;
        if (engine != null) { engine.stop(); engine.shutdown(); engine = null; }
        super.handleOnDestroy();
    }
}
