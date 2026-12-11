package com.patwin.ai;

import android.Manifest;
import android.content.Intent;
import android.os.Bundle;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import java.util.ArrayList;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(
    name = "PatwinSTT",
    permissions = {
        @Permission(alias = "speech", strings = { Manifest.permission.RECORD_AUDIO })
    }
)
public class PatwinSTTPlugin extends Plugin {
    private SpeechRecognizer recognizer;
    private PluginCall activeCall;

    @PluginMethod
    public void listen(PluginCall call) {
        if (getPermissionState("speech") != PermissionState.GRANTED) {
            requestPermissionForAlias("speech", call, "permissionCallback");
            return;
        }
        startRecognition(call);
    }

    @PermissionCallback
    private void permissionCallback(PluginCall call) {
        if (getPermissionState("speech") != PermissionState.GRANTED) {
            call.reject("Microphone permission was not granted.");
            return;
        }
        startRecognition(call);
    }

    private void startRecognition(PluginCall call) {
        if (!SpeechRecognizer.isRecognitionAvailable(getContext())) {
            call.reject("Android speech recognition is unavailable. Install or enable a speech recognition service.");
            return;
        }
        stopCurrent();
        activeCall = call;
        try {
            recognizer = SpeechRecognizer.createSpeechRecognizer(getContext());
            recognizer.setRecognitionListener(new RecognitionListener() {
                @Override public void onReadyForSpeech(Bundle params) {}
                @Override public void onBeginningOfSpeech() {}
                @Override public void onRmsChanged(float rmsdB) {}
                @Override public void onBufferReceived(byte[] buffer) {}
                @Override public void onEndOfSpeech() {}
                @Override public void onEvent(int eventType, Bundle params) {}
                @Override public void onPartialResults(Bundle partialResults) {}

                @Override public void onResults(Bundle results) {
                    ArrayList<String> matches = results == null ? null :
                        results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    String transcript = matches == null || matches.isEmpty() ? "" : matches.get(0);
                    PluginCall pending = activeCall;
                    activeCall = null;
                    destroyRecognizer();
                    if (pending == null) return;
                    if (transcript.trim().isEmpty()) {
                        pending.reject("No speech was recognized. Please try again.");
                    } else {
                        JSObject result = new JSObject();
                        result.put("text", transcript);
                        pending.resolve(result);
                    }
                }

                @Override public void onError(int error) {
                    PluginCall pending = activeCall;
                    activeCall = null;
                    destroyRecognizer();
                    if (pending != null) pending.reject("Android speech recognition failed (code " + error + "). Check microphone permission and speech services.");
                }
            });

            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, call.getString("lang", "en-US"));
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, call.getString("lang", "en-US"));
            intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false);
            recognizer.startListening(intent);
        } catch (Exception error) {
            activeCall = null;
            destroyRecognizer();
            call.reject("Could not start Android speech recognition: " + error.getMessage());
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        PluginCall pending = activeCall;
        activeCall = null;
        destroyRecognizer();
        if (pending != null) pending.reject("Voice input was stopped.");
        call.resolve();
    }

    private void stopCurrent() {
        if (recognizer != null) {
            try { recognizer.cancel(); } catch (Exception ignored) {}
            destroyRecognizer();
        }
        if (activeCall != null) {
            activeCall.reject("A new voice input session started.");
            activeCall = null;
        }
    }

    private void destroyRecognizer() {
        if (recognizer != null) {
            try { recognizer.destroy(); } catch (Exception ignored) {}
            recognizer = null;
        }
    }

    @Override
    protected void handleOnDestroy() {
        stopCurrent();
        super.handleOnDestroy();
    }
}
