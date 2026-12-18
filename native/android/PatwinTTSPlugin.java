package com.patwin.ai;

import android.os.Handler;
import android.os.Bundle;
import android.media.AudioAttributes;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import java.util.Locale;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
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
                @Override public void onStart(String id) { handler.post(() -> { /* native playback started */ }); }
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

    @PluginMethod public void listVoices(PluginCall call) {
        if (!ready || engine == null) {
            JSObject empty = new JSObject();
            empty.put("voices", new JSArray());
            call.resolve(empty);
            return;
        }
        JSArray voices = new JSArray();
        Set<Voice> available = engine.getVoices();
        if (available != null) for (Voice voice : available) {
            JSObject item = new JSObject();
            item.put("name", voice.getName());
            item.put("locale", voice.getLocale() == null ? "" : voice.getLocale().toLanguageTag());
            item.put("networkRequired", voice.isNetworkConnectionRequired());
            item.put("quality", voice.getQuality());
            voices.put(item);
        }
        JSObject result = new JSObject();
        result.put("voices", voices);
        call.resolve(result);
    }

    @PluginMethod public void speak(PluginCall call) {
        String text = call.getString("text", "");
        if (text.trim().isEmpty()) {
            call.reject("No text to speak.");
            return;
        }
        String lang = call.getString("lang", "en-GB");
        String voiceName = call.getString("voiceName", "");
        double rate = call.getDouble("rate", 0.96);
        double pitch = call.getDouble("pitch", 0.90);
        handler.post(() -> speakWhenReady(call, text, lang, rate, pitch, voiceName, 0));
    }

    private void speakWhenReady(PluginCall call, String text, String lang, double rate, double pitch, String voiceName, int attempt) {
        if (!ready || engine == null) {
            if (attempt < 50) {
                handler.postDelayed(() -> speakWhenReady(call, text, lang, rate, pitch, voiceName, attempt + 1), 100);
            } else {
                call.reject("Android Text-to-Speech initialization timed out. Reopen Patwin AI and check the installed speech engine.");
            }
            return;
        }
        try {
            Locale locale = Locale.forLanguageTag(lang);
            int languageResult = engine.setLanguage(locale);
            if (languageResult == TextToSpeech.LANG_MISSING_DATA || languageResult == TextToSpeech.LANG_NOT_SUPPORTED) {
                call.reject("The requested language is not supported by the installed Android speech engine.");
                return;
            }
            if (voiceName != null && !voiceName.trim().isEmpty()) {
                Set<Voice> available = engine.getVoices();
                Voice selected = null;
                if (available != null) for (Voice voice : available) {
                    if (voiceName.equals(voice.getName())) { selected = voice; break; }
                }
                if (selected == null) {
                    call.reject("The selected Android voice is no longer installed. Refresh the voice list and choose another.");
                    return;
                }
                int selectedLanguage = engine.setLanguage(selected.getLocale());
                if (selectedLanguage == TextToSpeech.LANG_MISSING_DATA || selectedLanguage == TextToSpeech.LANG_NOT_SUPPORTED) {
                    call.reject("The selected voice language is unavailable. Choose another installed voice.");
                    return;
                }
                engine.setVoice(selected);
            }
            engine.setSpeechRate((float)Math.max(0.65, Math.min(1.35, rate)));
            engine.setPitch((float)Math.max(0.65, Math.min(1.35, pitch)));
            String id = UUID.randomUUID().toString();
            synchronized (this) { pending.put(id, call); }
            Bundle speechParams = new Bundle();
            speechParams.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 1.0f);
            int result = engine.speak(text, TextToSpeech.QUEUE_FLUSH, speechParams, id);
            if (result == TextToSpeech.ERROR) {
                synchronized (this) { pending.remove(id); }
                call.reject("Android Text-to-Speech could not start this voice.");
            } else {
                long timeoutMs = Math.max(10000L, Math.min(90000L, text.length() * 150L));
                handler.postDelayed(() -> finish(id, false, "Android speech timed out before completion."), timeoutMs);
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
