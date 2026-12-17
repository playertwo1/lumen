package com.coucou.android

import java.io.File

/** Locates the desktop reference sources (windows/src/...) so tests can compare against them. */
object ReferenceFiles {
    private fun repoRoot(): File {
        var dir: File? = File(System.getProperty("user.dir")).absoluteFile
        while (dir != null) {
            if (File(dir, "windows/src/core/pills.ts").exists()) return dir
            dir = dir.parentFile
        }
        error("repo root with windows/src not found from ${System.getProperty("user.dir")}")
    }

    fun read(path: String): String = File(repoRoot(), path).readText()
    fun file(path: String): File = File(repoRoot(), path)

    /**
     * A desktop file that no longer exists in the repo, frozen under src/test/resources/frozen/. The desktop removed
     * its Mochi renderer in #576 (commit 44ab4205) and the Android port is now the only one; these copies are the
     * last desktop versions (44ab4205^), kept as the reference the port is checked against.
     */
    fun frozen(name: String): String = ReferenceFiles::class.java.getResourceAsStream("/frozen/$name")
        ?.bufferedReader()?.use { it.readText() } ?: error("frozen reference $name is missing")
}
