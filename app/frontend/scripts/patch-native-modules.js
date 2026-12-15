const fs = require('fs');
const path = require('path');

// 1. Patch llama.rn
const llamaResolverPath = path.resolve(__dirname, '../node_modules/llama.rn/android/src/main/java/com/rnllama/JSCallInvokerResolver.java');
const llamaModulePath = path.resolve(__dirname, '../node_modules/llama.rn/android/src/main/java/com/rnllama/RNLlamaModule.java');

const llamaResolverContent = `package com.rnllama;

import androidx.annotation.OptIn;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.common.annotations.FrameworkAPI;
import com.facebook.react.turbomodule.core.CallInvokerHolderImpl;

public class JSCallInvokerResolver {

  @OptIn(markerClass = FrameworkAPI.class)
  public static CallInvokerHolderImpl getJSCallInvokerHolder(ReactApplicationContext context) {
    try {
      var method = context.getClass().getMethod("getJSCallInvokerHolder");
      return (CallInvokerHolderImpl) method.invoke(context);
    } catch (Exception ignored) {
    }
    try {
      var catalystInstance = context.getClass().getMethod("getCatalystInstance").invoke(context);
      assert catalystInstance != null;
      var method = catalystInstance.getClass().getMethod("getJSCallInvokerHolder");
      return (CallInvokerHolderImpl) method.invoke(catalystInstance);
    } catch (Exception e) {
      throw new RuntimeException("Failed to get JSCallInvokerHolder", e);
    }
  }

  @OptIn(markerClass = FrameworkAPI.class)
  public static long getJavaScriptContextHolder(ReactApplicationContext context) {
    try {
      var method = context.getClass().getMethod("getJavaScriptContextHolder");
      var holder = method.invoke(context);
      var getMethod = holder.getClass().getMethod("get");
      return (Long) getMethod.invoke(holder);
    } catch (Exception e) {
      throw new RuntimeException("Failed to get JavaScriptContextHolder", e);
    }
  }
}
`;

if (fs.existsSync(path.dirname(llamaResolverPath))) {
  fs.writeFileSync(llamaResolverPath, llamaResolverContent, 'utf8');
}

if (fs.existsSync(llamaModulePath)) {
  let content = fs.readFileSync(llamaModulePath, 'utf8');
  content = content.replace(
    /long jsContextPointer = context\.getJavaScriptContextHolder\(\)\.get\(\);\s*CallInvokerHolderImpl holder =\s*\(CallInvokerHolderImpl\) context\.getCatalystInstance\(\)\.getJSCallInvokerHolder\(\);/g,
    'long jsContextPointer = JSCallInvokerResolver.getJavaScriptContextHolder(context);\n      CallInvokerHolderImpl holder = JSCallInvokerResolver.getJSCallInvokerHolder(context);'
  );
  fs.writeFileSync(llamaModulePath, content, 'utf8');
}

// 2. Patch whisper.rn
const whisperNewArchPath = path.resolve(__dirname, '../node_modules/whisper.rn/android/src/newarch/java/com/rnwhisper/RNWhisperModule.java');
const whisperOldArchPath = path.resolve(__dirname, '../node_modules/whisper.rn/android/src/oldarch/java/com/rnwhisper/RNWhisperModule.java');

for (const p of [whisperNewArchPath, whisperOldArchPath]) {
  if (fs.existsSync(p)) {
    let content = fs.readFileSync(p, 'utf8');
    content = content.replace(
      /long jsContextPointer = context\.getJavaScriptContextHolder\(\)\.get\(\);\s*CallInvokerHolderImpl holder =\s*\(CallInvokerHolderImpl\) context\.getCatalystInstance\(\)\.getJSCallInvokerHolder\(\);/g,
      'long jsContextPointer = JSCallInvokerResolver.getJavaScriptContextHolder(context);\n      CallInvokerHolderImpl holder = JSCallInvokerResolver.getJSCallInvokerHolder(context);'
    );
    fs.writeFileSync(p, content, 'utf8');
  }
}

// 3. Patch @fugood/react-native-audio-pcm-stream AudioRecord spin-loop, async stop, and MIC fallback
const liveAudioStreamPath = path.resolve(
  __dirname,
  '../node_modules/@fugood/react-native-audio-pcm-stream/android/src/main/java/com/imxiqi/rnliveaudiostream/RNLiveAudioStreamModule.java'
);

const liveAudioStreamPatched = `package com.imxiqi.rnliveaudiostream;

import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder.AudioSource;
import android.util.Base64;
import android.util.Log;

import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.ReadableMap;
import com.facebook.react.modules.core.DeviceEventManagerModule;

import java.lang.Math;

public class RNLiveAudioStreamModule extends ReactContextBaseJavaModule {

    private final ReactApplicationContext reactContext;
    private DeviceEventManagerModule.RCTDeviceEventEmitter eventEmitter;

    private int sampleRateInHz;
    private int channelConfig;
    private int audioFormat;
    private int audioSource;

    private AudioRecord recorder = null;
    private Thread recordingThread = null;
    private int bufferSize;
    private volatile boolean isRecording;

    public RNLiveAudioStreamModule(ReactApplicationContext reactContext) {
        super(reactContext);
        this.reactContext = reactContext;
    }

    @Override
    public String getName() {
        return "RNLiveAudioStream";
    }

    @ReactMethod
    public void init(ReadableMap options, Promise promise) {
        if (isRecording || recordingThread != null) {
            stopInternal();
        }
        if (recorder != null) {
            try {
                if (recorder.getRecordingState() == AudioRecord.RECORDSTATE_RECORDING) {
                    recorder.stop();
                }
            } catch (Exception ignored) {
            }
            try {
                recorder.release();
            } catch (Exception ignored) {
            }
            recorder = null;
        }

        sampleRateInHz = 44100;
        if (options.hasKey("sampleRate")) {
            sampleRateInHz = options.getInt("sampleRate");
        }

        channelConfig = AudioFormat.CHANNEL_IN_MONO;
        if (options.hasKey("channels")) {
            if (options.getInt("channels") == 2) {
                channelConfig = AudioFormat.CHANNEL_IN_STEREO;
            }
        }

        audioFormat = AudioFormat.ENCODING_PCM_16BIT;
        if (options.hasKey("bitsPerSample")) {
            if (options.getInt("bitsPerSample") == 8) {
                audioFormat = AudioFormat.ENCODING_PCM_8BIT;
            }
        }

        audioSource = AudioSource.VOICE_RECOGNITION;
        if (options.hasKey("audioSource")) {
            audioSource = options.getInt("audioSource");
        }

        isRecording = false;
        eventEmitter = reactContext.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class);

        bufferSize = AudioRecord.getMinBufferSize(sampleRateInHz, channelConfig, audioFormat);

        if (options.hasKey("bufferSize")) {
            bufferSize = Math.max(bufferSize, options.getInt("bufferSize"));
        }
        if (bufferSize <= 0) {
            bufferSize = 4096;
        }

        int recordingBufferSize = bufferSize * 3;
        AudioRecord created = new AudioRecord(audioSource, sampleRateInHz, channelConfig, audioFormat, recordingBufferSize);
        if (created.getState() != AudioRecord.STATE_INITIALIZED && audioSource != AudioSource.MIC) {
            try {
                created.release();
            } catch (Exception ignored) {
            }
            created = new AudioRecord(AudioSource.MIC, sampleRateInHz, channelConfig, audioFormat, recordingBufferSize);
        }

        recorder = created;
        if (recorder.getState() != AudioRecord.STATE_INITIALIZED) {
            try {
                recorder.release();
            } catch (Exception ignored) {
            }
            recorder = null;
            promise.reject("AUDIO_INIT_FAILED", "AudioRecord initialization failed");
        } else {
            promise.resolve(null);
        }
    }

    @ReactMethod
    public void start() {
        if (recorder == null || isRecording) return;
        final AudioRecord activeRecorder = recorder;
        isRecording = true;
        try {
            activeRecorder.startRecording();
        } catch (Exception e) {
            isRecording = false;
            Log.e("RNLiveAudioStream", "startRecording failed: " + e.getMessage());
            return;
        }

        recordingThread = new Thread(new Runnable() {
            public void run() {
                try {
                    int bytesRead;
                    String base64Data;
                    byte[] buffer = new byte[bufferSize];

                    while (isRecording) {
                        bytesRead = activeRecorder.read(buffer, 0, buffer.length);

                        if (bytesRead < 0) {
                            Log.e("RNLiveAudioStream", "AudioRecord.read error: " + bytesRead + "; stopping recording.");
                            isRecording = false;
                            break;
                        }

                        if (bytesRead == 0) {
                            try {
                                Thread.sleep(10);
                            } catch (InterruptedException ie) {
                                Thread.currentThread().interrupt();
                                break;
                            }
                            continue;
                        }

                        base64Data = Base64.encodeToString(buffer, 0, bytesRead, Base64.NO_WRAP);
                        if (eventEmitter != null) {
                            eventEmitter.emit("data", base64Data);
                        }
                    }
                    try {
                        if (activeRecorder.getRecordingState() == AudioRecord.RECORDSTATE_RECORDING) {
                            activeRecorder.stop();
                        }
                    } catch (Exception stopEx) {
                        Log.w("RNLiveAudioStream", "Error stopping AudioRecord: " + stopEx.getMessage());
                    }
                } catch (Exception e) {
                    e.printStackTrace();
                } finally {
                    try {
                        activeRecorder.release();
                    } catch (Exception releaseEx) {
                        Log.w("RNLiveAudioStream", "Error releasing AudioRecord: " + releaseEx.getMessage());
                    }
                    if (recorder == activeRecorder) {
                        recorder = null;
                    }
                }
            }
        });

        recordingThread.start();
    }

    private void stopInternal() {
        isRecording = false;
        final AudioRecord activeRecorder = recorder;
        if (activeRecorder != null) {
            try {
                if (activeRecorder.getRecordingState() == AudioRecord.RECORDSTATE_RECORDING) {
                    activeRecorder.stop();
                }
            } catch (Exception ignored) {
            }
        }
        Thread t = recordingThread;
        if (t != null && t != Thread.currentThread()) {
            try {
                t.join(400);
            } catch (InterruptedException ie) {
                Thread.currentThread().interrupt();
            }
        }
        recordingThread = null;
    }

    @ReactMethod
    public void stop(Promise promise) {
        stopInternal();
        promise.resolve(null);
    }
}
`;

if (fs.existsSync(liveAudioStreamPath)) {
  const original = fs.readFileSync(liveAudioStreamPath, 'utf8');
  if (!original.includes('stop(Promise promise)')) {
    fs.writeFileSync(liveAudioStreamPath, liveAudioStreamPatched, 'utf8');
  }
}

console.log('[patch-native-modules] Successfully verified/applied JSI Bridgeless and RNLiveAudioStream patches');
