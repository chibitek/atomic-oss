package com.openmausbot.companion

import java.io.File
import kotlin.test.Test
import kotlin.test.assertTrue

class LauncherBrandingTest {
    @Test fun launcherKeepsAtomicNameAndChibiArtwork() {
        val resources = generateSequence(File(".").absoluteFile) { it.parentFile }
            .flatMap { sequenceOf(File(it, "src/main/res"), File(it, "app/src/main/res")) }
            .first { File(it, "values/strings.xml").isFile }
        assertTrue(File(resources, "values/strings.xml").readText()
            .contains("<string name=\"app_name\">Atomic</string>"))
        for (icon in listOf("ic_launcher", "ic_launcher_round")) {
            val xml = File(resources, "mipmap-anydpi-v26/$icon.xml").readText()
            assertTrue(xml.contains("@mipmap/ic_launcher_foreground"))
            assertTrue(!xml.contains("@drawable/ic_launcher_monochrome"))
        }
        for (density in listOf("mdpi", "hdpi", "xhdpi", "xxhdpi", "xxxhdpi")) {
            assertTrue(File(resources, "mipmap-$density/ic_launcher_foreground.png").length() > 0)
        }
    }
}
