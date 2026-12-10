package com.patwin.ai;

import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import java.util.Locale;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "PatwinTTS")
public class PatwinTTSPlugin extends Plugin implements TextToSpeech.OnInitListener {
    private TextToSpeech engine;
    private boolean ready = false;
    private final Map<String, PluginCall> pending = new HashMap<>();

    @Override public void load() {
        engine = new TextToSpeech(getContext(), this);
    }

    @Override public void onInit(int status) {
        ready = status == TextToSpeech.SUCCESS;
        if (ready) {
            engine.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                @Override public void onStart(String id) {}
                @Override public void onDone(String id) { finish(id, true, null); }
                @Override public void onError(String id) { finish(id, false, "Android speech engine failed."); }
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
        if (text.trim().isEmpty()) { call.reject("No text to speak."); return; }
        if (!ready || engine == null) { call.reject("Android Text-to-Speech is not ready. Check that a speech engine is installed."); return; }
        String lang = call.getString("lang", "en-GB");
        double rate = call.getDouble("rate", 0.90);
        double pitch = call.getDouble("pitch", 0.78);
        double volume = call.getDouble("volume", 1.0);
        try {
            Locale locale = Locale.forLanguageTag(lang);
            int languageResult = engine.setLanguage(locale);
            if (languageResult == TextToSpeech.LANG_MISSING_DATA || languageResult == TextToSpeech.LANG_NOT_SUPPORTED) {
                call.reject("The Android speech engine does not have the selected language installed.");
                return;
            }
            engine.setSpeechRate((float)Math.max(0.5, Math.min(1.5, rate)));
            engine.setPitch((float)Math.max(0.5, Math.min(1.5, pitch)));
            String id = UUID.randomUUID().toString();
            pending.put(id, call);
            int result = engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, id);
            if (result == TextToSpeech.ERROR) {
                pending.remove(id);
                call.reject("Android Text-to-Speech could not start.");
            }
        } catch (Exception ex) {
            call.reject("Android voice error: " + ex.getMessage());
        }
    }

    @PluginMethod public void stop(PluginCall call) {
        if (engine != null) engine.stop();
        for (PluginCall pendingCall : pending.values()) pendingCall.reject("Speech stopped.");
        pending.clear();
        call.resolve();
    }

    @Override protected void handleOnDestroy() {
        if (engine != null) { engine.stop(); engine.shutdown(); engine = null; }
        ready = false;
        super.handleOnDestroy();
    }
}