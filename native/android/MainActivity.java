package com.patwin.ai;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(PatwinTTSPlugin.class);
        registerPlugin(PatwinSTTPlugin.class);
        super.onCreate(savedInstanceState);
    }
}