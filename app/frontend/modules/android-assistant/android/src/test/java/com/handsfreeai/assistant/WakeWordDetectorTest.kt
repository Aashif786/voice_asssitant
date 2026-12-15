package com.handsfreeai.assistant

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WakeWordDetectorTest {

    @Test
    fun estimateSyllables_handlesCommonWakePhrases() {
        assertEquals(4, WakeWordDetector.estimateSyllables("Hey Assistant"))
        assertEquals(3, WakeWordDetector.estimateSyllables("Hey Aria"))
        assertEquals(2, WakeWordDetector.estimateSyllables("Hello"))
        assertEquals(2, WakeWordDetector.estimateSyllables("   "))
    }

    @Test
    fun computePhraseProfile_usesRelaxedMinFramesAndModulations() {
        val assistantProfile = WakeWordDetector.computePhraseProfile("Hey Assistant")
        assertEquals(4, assistantProfile.syllables)
        assertEquals(5, assistantProfile.minFrames)
        assertEquals(1, assistantProfile.minModulations)

        val ariaProfile = WakeWordDetector.computePhraseProfile("Hey Aria")
        assertEquals(3, ariaProfile.syllables)
        assertEquals(4, ariaProfile.minFrames)
        assertEquals(1, ariaProfile.minModulations)

        val helloProfile = WakeWordDetector.computePhraseProfile("Hello")
        assertEquals(2, helloProfile.syllables)
        assertEquals(4, helloProfile.minFrames)
        assertEquals(0, helloProfile.minModulations)
    }

    @Test
    fun dynamicThreshold_usesRealisticBaseRmsAndNoiseFloorMultiplier() {
        assertEquals(260.0, WakeWordDetector.baseRmsForSensitivity("high"), 0.001)
        assertEquals(420.0, WakeWordDetector.baseRmsForSensitivity("medium"), 0.001)
        assertEquals(750.0, WakeWordDetector.baseRmsForSensitivity("low"), 0.001)

        assertEquals(420.0, WakeWordDetector.computeDynamicThreshold(420.0, 100.0), 0.001)
        assertEquals(520.0, WakeWordDetector.computeDynamicThreshold(420.0, 200.0), 0.001)
    }

    @Test
    fun evaluateUtterance_matchesRealSpokenHeyAssistantWithGentleModulation() {
        val profile = WakeWordDetector.computePhraseProfile("Hey Assistant")
        // Gentle peak > 1.08x neighbors (would have failed old 1.15x threshold)
        val rmsList = listOf(500.0, 560.0, 500.0, 520.0, 590.0, 510.0)
        val zcrList = listOf(60, 45, 140, 55, 80, 135)

        val result = WakeWordDetector.evaluateUtterance(
            activeFrames = 6,
            voicedFrames = 3,
            rmsList = rmsList,
            zcrList = zcrList,
            profile = profile,
            sensitivity = "medium"
        )

        assertTrue("Expected Hey Assistant to match, got reason: ${result.reason}", result.matched)
        assertTrue(result.modulations >= 1)
        assertTrue(result.confidence >= 0.5)
    }

    @Test
    fun evaluateUtterance_matchesTwoSyllablePhraseWithoutModulation() {
        val profile = WakeWordDetector.computePhraseProfile("Hello")
        val rmsList = listOf(450.0, 455.0, 460.0, 455.0)
        val zcrList = listOf(50, 65, 130, 80)

        val result = WakeWordDetector.evaluateUtterance(
            activeFrames = 4,
            voicedFrames = 2,
            rmsList = rmsList,
            zcrList = zcrList,
            profile = profile,
            sensitivity = "medium"
        )

        assertTrue("Expected 2-syllable phrase to match with 0 modulations, got: ${result.reason}", result.matched)
    }

    @Test
    fun evaluateUtterance_rejectsTooShortAndTooLongUtterances() {
        val profile = WakeWordDetector.computePhraseProfile("Hey Assistant")

        val tooShort = WakeWordDetector.evaluateUtterance(
            activeFrames = 3,
            voicedFrames = 2,
            rmsList = listOf(500.0, 600.0, 500.0),
            zcrList = listOf(50, 60, 55),
            profile = profile,
            sensitivity = "medium"
        )
        assertFalse(tooShort.matched)

        val tooLongFrames = profile.maxFrames + 1
        val tooLong = WakeWordDetector.evaluateUtterance(
            activeFrames = tooLongFrames,
            voicedFrames = tooLongFrames / 2,
            rmsList = List(tooLongFrames) { if (it % 2 == 0) 600.0 else 450.0 },
            zcrList = List(tooLongFrames) { 70 },
            profile = profile,
            sensitivity = "medium"
        )
        assertFalse(tooLong.matched)
    }

    @Test
    fun evaluateUtterance_rejectsUnvoicedNoiseAndContinuousToneAndFlatSyllables() {
        val profile = WakeWordDetector.computePhraseProfile("Hey Assistant")

        // Unvoiced noise burst (voicedFrames = 0)
        val unvoiced = WakeWordDetector.evaluateUtterance(
            activeFrames = 6,
            voicedFrames = 0,
            rmsList = listOf(500.0, 650.0, 500.0, 650.0, 500.0, 480.0),
            zcrList = listOf(220, 260, 240, 250, 230, 210),
            profile = profile,
            sensitivity = "medium"
        )
        assertFalse(unvoiced.matched)

        // Monotonic continuous tone (>12 frames and >95% voiced)
        val tone = WakeWordDetector.evaluateUtterance(
            activeFrames = 14,
            voicedFrames = 14,
            rmsList = List(14) { if (it % 2 == 0) 600.0 else 500.0 },
            zcrList = List(14) { 60 },
            profile = profile,
            sensitivity = "medium"
        )
        assertFalse(tone.matched)

        // Flat energy with 0 modulations for 4-syllable phrase
        val flat = WakeWordDetector.evaluateUtterance(
            activeFrames = 6,
            voicedFrames = 3,
            rmsList = listOf(500.0, 505.0, 510.0, 508.0, 504.0, 500.0),
            zcrList = listOf(60, 70, 150, 80, 140, 65),
            profile = profile,
            sensitivity = "medium"
        )
        assertFalse(flat.matched)
    }
}
