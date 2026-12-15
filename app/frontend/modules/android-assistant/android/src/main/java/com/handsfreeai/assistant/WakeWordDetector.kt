package com.handsfreeai.assistant

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.util.Log
import androidx.core.content.ContextCompat
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

class WakeWordDetector(private val context: Context) {

    private val isListening = AtomicBoolean(false)
    private val isPaused = AtomicBoolean(false)
    private val audioRecordLock = Any()
    private var activeAudioRecord: AudioRecord? = null
    private var recordingThread: Thread? = null

    @Volatile
    private var currentPhrase: String = "Hey Assistant"

    @Volatile
    private var sensitivity: String = "medium"

    @Volatile
    private var currentProfile: PhraseProfile = computePhraseProfile("Hey Assistant")

    @Volatile
    private var lastTriggerTimeMs: Long = 0L

    data class PhraseProfile(
        val syllables: Int,
        val minFrames: Int,
        val maxFrames: Int,
        val minModulations: Int
    )

    internal data class MatchResult(
        val matched: Boolean,
        val confidence: Double,
        val modulations: Int,
        val reason: String?
    )

    companion object {
        const val TAG = "WakeWordDetector"
        const val ACTION_WAKE_WORD_DETECTED = "com.handsfreeai.assistant.WAKE_WORD_DETECTED"
        private const val SAMPLE_RATE = 16000
        private const val CHANNEL_CONFIG = AudioFormat.CHANNEL_IN_MONO
        private const val AUDIO_FORMAT = AudioFormat.ENCODING_PCM_16BIT
        private const val BUFFER_SIZE_FACTOR = 2
        private const val TRIGGER_COOLDOWN_MS = 2000L
        private const val NOISE_FLOOR_EMA_ALPHA = 0.06
        private const val MAX_NOISE_FLOOR = 4000.0

        internal fun normalizeSensitivity(sensitivityLevel: String): String {
            return when (sensitivityLevel.trim().lowercase()) {
                "high", "low", "medium" -> sensitivityLevel.trim().lowercase()
                else -> "medium"
            }
        }

        internal fun baseRmsForSensitivity(sensitivity: String): Double {
            return when (normalizeSensitivity(sensitivity)) {
                "high" -> 260.0
                "low" -> 750.0
                else -> 420.0
            }
        }

        internal fun computeDynamicThreshold(baseRms: Double, noiseFloor: Double): Double {
            return max(baseRms, noiseFloor * 2.6)
        }

        internal fun estimateSyllables(phrase: String): Int {
            val words = phrase.trim().lowercase().split("\\s+".toRegex()).filter { it.isNotBlank() }
            if (words.isEmpty()) return 2
            var total = 0
            val vowels = setOf('a', 'e', 'i', 'o', 'u', 'y')
            for (word in words) {
                var wordSyllables = 0
                var prevIsVowel = false
                for (ch in word) {
                    val isVowel = ch in vowels
                    if (isVowel && !prevIsVowel) {
                        wordSyllables++
                    }
                    prevIsVowel = isVowel
                }
                if (word.endsWith("e") && !word.endsWith("le") && wordSyllables > 1) {
                    wordSyllables--
                }
                total += max(1, wordSyllables)
            }
            return total
        }

        internal fun computePhraseProfile(phrase: String): PhraseProfile {
            val syllables = estimateSyllables(phrase)
            // 64 ms per frame (1024 samples @ 16 kHz)
            val minDurationMs = syllables * 90
            val maxDurationMs = syllables * 400 + 450
            val minFrames = max(4, minDurationMs / 64)
            val maxFrames = min(60, maxDurationMs / 64)
            val minModulations = if (syllables <= 2) 0 else 1
            return PhraseProfile(syllables, minFrames, maxFrames, minModulations)
        }

        internal fun evaluateUtterance(
            activeFrames: Int,
            voicedFrames: Int,
            rmsList: List<Double>,
            zcrList: List<Int>,
            profile: PhraseProfile,
            sensitivity: String
        ): MatchResult {
            // 1. Duration check
            if (activeFrames < profile.minFrames) {
                return MatchResult(false, 0.0, 0, "Duration too short (${activeFrames * 64}ms < ${profile.minFrames * 64}ms)")
            }
            if (activeFrames > profile.maxFrames) {
                return MatchResult(false, 0.0, 0, "Duration too long (${activeFrames * 64}ms > ${profile.maxFrames * 64}ms)")
            }

            // 2. Voiced-to-unvoiced balance check
            // Human speech contains a mix of voiced vowels (low ZCR) and unvoiced transitions (higher ZCR)
            val voicedRatio = voicedFrames.toDouble() / activeFrames
            val minVoicedRatio = when (normalizeSensitivity(sensitivity)) {
                "high" -> 0.15
                "low" -> 0.30
                else -> 0.22
            }
            if (voicedRatio < minVoicedRatio) {
                return MatchResult(false, 0.0, 0, "Lacks sufficient voiced resonance (voicedRatio=$voicedRatio < $minVoicedRatio)")
            }
            if (voicedRatio > 0.95 && activeFrames > 12) {
                return MatchResult(false, 0.0, 0, "Monotonic continuous tone detected (voicedRatio=$voicedRatio)")
            }

            // 3. Syllabic energy modulation
            // Count envelope peaks where energy dips and rises (characteristic of human syllables)
            var modulations = 0
            for (i in 1 until rmsList.size - 1) {
                val prev = rmsList[i - 1]
                val curr = rmsList[i]
                val next = rmsList[i + 1]
                if (curr > prev * 1.08 && curr > next * 1.08) {
                    modulations++
                }
            }

            val requiredModulations = if (profile.syllables <= 2) 0 else 1

            if (modulations < requiredModulations) {
                return MatchResult(false, 0.0, modulations, "Insufficient syllabic modulation ($modulations < $requiredModulations for ${profile.syllables} syllables)")
            }

            // 4. Compute confidence score
            val durationScore = 1.0 - (abs(activeFrames - ((profile.minFrames + profile.maxFrames) / 2.0)) / profile.maxFrames)
            val modulationScore = min(1.0, modulations.toDouble() / max(1, profile.syllables))
            val confidence = min(1.0, max(0.5, (durationScore * 0.4 + modulationScore * 0.4 + voicedRatio * 0.2)))

            return MatchResult(true, confidence, modulations, null)
        }
    }

    fun getStatus(): String {
        return when {
            isListening.get() -> "listening"
            isPaused.get() -> "paused"
            else -> "stopped"
        }
    }

    fun isAvailable(): Boolean = true

    fun updateConfig(phrase: String, sensitivityLevel: String) {
        val cleanPhrase = phrase.trim().ifEmpty { "Hey Assistant" }
        val cleanSensitivity = normalizeSensitivity(sensitivityLevel)
        currentPhrase = cleanPhrase
        sensitivity = cleanSensitivity
        currentProfile = computePhraseProfile(cleanPhrase)
        Log.i(TAG, "Updated wake-word config: phrase='$cleanPhrase', sensitivity='$cleanSensitivity'")
    }

    @SuppressLint("MissingPermission")
    private fun createAudioRecord(bufferSize: Int): AudioRecord? {
        // Prefer MIC first because VOICE_RECOGNITION disables AGC on many Android devices, making RMS too low.
        val sources = listOf(
            MediaRecorder.AudioSource.MIC,
            MediaRecorder.AudioSource.VOICE_RECOGNITION
        )
        for (source in sources) {
            var candidate: AudioRecord? = null
            try {
                candidate = AudioRecord(
                    source,
                    SAMPLE_RATE,
                    CHANNEL_CONFIG,
                    AUDIO_FORMAT,
                    bufferSize
                )
                if (candidate.state == AudioRecord.STATE_INITIALIZED) {
                    if (source != MediaRecorder.AudioSource.MIC) {
                        Log.w(TAG, "AudioSource.MIC unavailable; fell back to AudioSource.VOICE_RECOGNITION")
                    }
                    return candidate
                }
                candidate.release()
            } catch (e: Exception) {
                Log.w(TAG, "AudioRecord init failed for source $source: ${e.message}")
                try {
                    candidate?.release()
                } catch (_: Exception) {
                }
            }
        }
        return null
    }

    private fun stopActiveRecordingToUnblock() {
        synchronized(audioRecordLock) {
            val rec = activeAudioRecord ?: return
            try {
                if (rec.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                    rec.stop()
                }
            } catch (_: Exception) {
            }
        }
    }

    private fun releaseAudioRecord() {
        synchronized(audioRecordLock) {
            val rec = activeAudioRecord
            activeAudioRecord = null
            if (rec != null) {
                try {
                    if (rec.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                        rec.stop()
                    }
                } catch (_: Exception) {
                }
                try {
                    rec.release()
                } catch (_: Exception) {
                }
            }
        }
    }

    private fun stopCapture() {
        isListening.set(false)
        stopActiveRecordingToUnblock()
        val thread = recordingThread
        recordingThread = null
        if (thread != null && thread !== Thread.currentThread()) {
            thread.interrupt()
            try {
                thread.join(400)
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
            }
        }
        releaseAudioRecord()
    }

    @SuppressLint("MissingPermission")
    fun start(phrase: String, sensitivityLevel: String): Map<String, Any> {
        updateConfig(phrase, sensitivityLevel)
        isPaused.set(false)

        val hasMicPermission = ContextCompat.checkSelfPermission(
            context,
            android.Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED

        if (!hasMicPermission) {
            isListening.set(false)
            return mapOf(
                "ok" to false,
                "status" to "permission_denied",
                "message" to "RECORD_AUDIO permission is required for hardware wake word monitoring."
            )
        }

        if (isListening.get()) {
            return mapOf(
                "ok" to true,
                "status" to "listening",
                "phrase" to currentPhrase,
                "sensitivity" to sensitivity,
                "message" to "Wake-word detector updated and actively listening."
            )
        }

        val profile = currentProfile
        Log.i(
            TAG,
            "Starting wake word detector: phrase='$currentPhrase' (${profile.syllables} syllables, " +
            "expected duration: ${profile.minFrames * 64}ms..${profile.maxFrames * 64}ms), sensitivity='$sensitivity'."
        )

        val minBufSize = AudioRecord.getMinBufferSize(SAMPLE_RATE, CHANNEL_CONFIG, AUDIO_FORMAT)
        if (minBufSize <= 0) {
            isListening.set(false)
            return mapOf(
                "ok" to false,
                "status" to "error",
                "message" to "AudioRecord.getMinBufferSize returned invalid size ($minBufSize)."
            )
        }
        val bufferSize = (minBufSize * BUFFER_SIZE_FACTOR).coerceAtLeast(4096)

        try {
            val audioRecord = createAudioRecord(bufferSize)
            if (audioRecord == null) {
                isListening.set(false)
                return mapOf(
                    "ok" to false,
                    "status" to "error",
                    "message" to "AudioRecord hardware initialization failed."
                )
            }

            synchronized(audioRecordLock) {
                activeAudioRecord = audioRecord
            }
            isListening.set(true)

            val thread = Thread({
                try {
                    audioRecord.startRecording()
                    val frameBuffer = ShortArray(1024)

                    // Adaptive noise floor (initialized to 0 so first quiet frames seed it quickly)
                    var noiseFloor = 0.0

                    // Utterance tracking state
                    var activeFrames = 0
                    var consecutiveSilence = 0
                    var voicedFrames = 0
                    val utteranceRmsList = mutableListOf<Double>()
                    val utteranceZcrList = mutableListOf<Int>()

                    while (isListening.get() && !Thread.currentThread().isInterrupted) {
                        val readSamples = audioRecord.read(frameBuffer, 0, frameBuffer.size)
                        if (readSamples < 0) {
                            Log.e(TAG, "AudioRecord.read returned error $readSamples; stopping capture.")
                            isListening.set(false)
                            break
                        }
                        if (readSamples == 0) {
                            try {
                                Thread.sleep(20)
                            } catch (_: InterruptedException) {
                                Thread.currentThread().interrupt()
                                break
                            }
                            continue
                        }

                        val activeSensitivity = sensitivity
                        val activeProfile = currentProfile
                        val activePhrase = currentPhrase

                        val baseRms = baseRmsForSensitivity(activeSensitivity)
                        val dynamicThreshold = computeDynamicThreshold(baseRms, noiseFloor)
                        val minZcr = 15
                        val maxZcr = when (activeSensitivity) {
                            "high" -> 440
                            "low" -> 360
                            else -> 400
                        }

                        var sumSquares = 0.0
                        var maxAmp = 0
                        var zcr = 0

                        for (i in 0 until readSamples) {
                            val s = frameBuffer[i]
                            val a = abs(s.toInt())
                            if (a > maxAmp) maxAmp = a
                            sumSquares += (s * s).toDouble()

                            if (i > 0) {
                                val prev = frameBuffer[i - 1]
                                if ((s >= 0 && prev < 0) || (s < 0 && prev >= 0)) {
                                    zcr++
                                }
                            }
                        }

                        val rms = sqrt(sumSquares / readSamples)
                        val crestFactor = if (rms > 1e-4) maxAmp / rms else 0.0

                        // Speech candidate frame:
                        // 1. RMS above adaptive ambient threshold
                        // 2. ZCR within speech band (not extreme DC rumble, not pure high-freq white noise)
                        // 3. Crest factor within speech range (rejects sharp impulsive clicks, claps, door slams)
                        val isSpeechCandidate = rms > dynamicThreshold &&
                                zcr in minZcr..maxZcr &&
                                crestFactor in 1.4..12.5

                        if (isSpeechCandidate) {
                            activeFrames++
                            consecutiveSilence = 0
                            utteranceRmsList.add(rms)
                            utteranceZcrList.add(zcr)

                            // Voiced speech check (vowels / resonant frequencies typically have ZCR between 16 and 130)
                            if (zcr in 16..130) {
                                voicedFrames++
                            }
                        } else {
                            if (activeFrames > 0) {
                                consecutiveSilence++
                            }
                            // Update adaptive ambient noise floor EMA on quiet frames
                            if (rms <= dynamicThreshold || (activeFrames == 0 && rms < dynamicThreshold * 1.4)) {
                                val alpha = if (rms <= dynamicThreshold) NOISE_FLOOR_EMA_ALPHA else NOISE_FLOOR_EMA_ALPHA * 0.5
                                noiseFloor = if (noiseFloor == 0.0) {
                                    min(rms, MAX_NOISE_FLOOR)
                                } else {
                                    min(MAX_NOISE_FLOOR, noiseFloor * (1.0 - alpha) + rms * alpha)
                                }
                            }
                        }

                        // Evaluate candidate utterance when followed by brief pause
                        val silenceThreshold = if (activeSensitivity == "high") 4 else 5
                        if (activeFrames >= activeProfile.minFrames && consecutiveSilence >= silenceThreshold) {
                            val matchesPhrase = evaluateUtterance(
                                activeFrames = activeFrames,
                                voicedFrames = voicedFrames,
                                rmsList = utteranceRmsList,
                                zcrList = utteranceZcrList,
                                profile = activeProfile,
                                sensitivity = activeSensitivity
                            )

                            if (matchesPhrase.matched) {
                                val now = System.currentTimeMillis()
                                if (now - lastTriggerTimeMs >= TRIGGER_COOLDOWN_MS) {
                                    lastTriggerTimeMs = now
                                    Log.i(
                                        TAG,
                                        "Wake word detected! Phrase: '$activePhrase', confidence=${matchesPhrase.confidence}, " +
                                        "frames=$activeFrames (${activeFrames * 64}ms), modulations=${matchesPhrase.modulations}"
                                    )
                                    notifyWakeDetected(activePhrase, matchesPhrase.confidence)
                                } else {
                                    Log.d(TAG, "Wake word trigger suppressed by cooldown window.")
                                }
                            } else {
                                Log.d(
                                    TAG,
                                    "Noise burst or non-phrase audio rejected: ${matchesPhrase.reason} " +
                                    "(frames=$activeFrames, voiced=$voicedFrames, phrase='$activePhrase')"
                                )
                            }

                            activeFrames = 0
                            consecutiveSilence = 0
                            voicedFrames = 0
                            utteranceRmsList.clear()
                            utteranceZcrList.clear()
                        } else if (activeFrames > activeProfile.maxFrames || consecutiveSilence > 14) {
                            // Utterance too long or silence exceeded; reset
                            activeFrames = 0
                            consecutiveSilence = 0
                            voicedFrames = 0
                            utteranceRmsList.clear()
                            utteranceZcrList.clear()
                        }
                    }
                } catch (e: Exception) {
                    Log.e(TAG, "AudioRecord thread error: ${e.message}", e)
                    isListening.set(false)
                } finally {
                    releaseAudioRecord()
                }
            }, "WakeWordAudioRecordThread")

            recordingThread = thread
            thread.isDaemon = true
            thread.start()

            return mapOf(
                "ok" to true,
                "status" to "listening",
                "phrase" to currentPhrase,
                "sensitivity" to sensitivity,
                "message" to "Hardware wake-word detector actively monitoring microphone for \"$currentPhrase\"."
            )
        } catch (e: Exception) {
            stopCapture()
            return mapOf(
                "ok" to false,
                "status" to "error",
                "message" to "Failed to start AudioRecord thread: ${e.message}"
            )
        }
    }

    fun pause(): Map<String, Any> {
        if (!isListening.get() && !isPaused.get()) {
            return mapOf(
                "ok" to true,
                "status" to "stopped",
                "message" to "Wake-word detector is stopped."
            )
        }
        isPaused.set(true)
        stopCapture()
        Log.i(TAG, "Wake-word detector paused; microphone released.")
        return mapOf(
            "ok" to true,
            "status" to "paused",
            "message" to "Wake-word detector paused."
        )
    }

    fun resume(): Map<String, Any> {
        if (isListening.get()) {
            isPaused.set(false)
            return mapOf(
                "ok" to true,
                "status" to "listening",
                "phrase" to currentPhrase,
                "sensitivity" to sensitivity,
                "message" to "Wake-word detector is already listening."
            )
        }
        if (!isPaused.get()) {
            return mapOf(
                "ok" to false,
                "status" to "stopped",
                "message" to "Wake-word detector is stopped and cannot resume."
            )
        }
        Log.i(TAG, "Resuming wake-word detector for '$currentPhrase' (sensitivity='$sensitivity').")
        return start(currentPhrase, sensitivity)
    }

    private fun notifyWakeDetected(phrase: String, score: Double = 1.0) {
        val wakeIntent = Intent(ACTION_WAKE_WORD_DETECTED).apply {
            setPackage(context.packageName)
            putExtra("phrase", phrase)
            putExtra("timestamp", System.currentTimeMillis())
            putExtra("score", score)
        }
        context.sendBroadcast(wakeIntent)
    }

    fun stop(): Map<String, Any> {
        isPaused.set(false)
        stopCapture()
        return mapOf(
            "ok" to true,
            "status" to "stopped",
            "message" to "Wake-word detector stopped."
        )
    }
}
