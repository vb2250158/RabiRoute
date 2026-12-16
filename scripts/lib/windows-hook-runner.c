// Shared Windows command entry. The budget includes Node startup.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <wchar.h>
#include <stdio.h>
#include <string.h>

static char output[1024 * 1024];
static DWORD size;
static ULONGLONG deadlineMs;
static wchar_t search[32768], node[32768], command[32768], worker[32768], entry[32768];

static DWORD readReply(HANDLE pipe) {
    DWORD n;
    while (size < sizeof(output) && ReadFile(pipe, output + size, sizeof(output) - size, &n, NULL) && n) {
        size += n;
        if (output[size - 1] == '\n') return 0;
    }
    return 1;
}

static BOOL sameUser(HANDLE pipe) {
    ULONG pid;
    HANDLE process, local, remote;
    BYTE a[sizeof(TOKEN_USER)+SECURITY_MAX_SID_SIZE], b[sizeof(TOKEN_USER)+SECURITY_MAX_SID_SIZE];
    DWORD n;
    if (!GetNamedPipeServerProcessId(pipe, &pid)) return FALSE;
    process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    return process && OpenProcessToken(process, TOKEN_QUERY, &remote)
        && OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &local)
        && GetTokenInformation(local, TokenUser, a, sizeof(a), &n)
        && GetTokenInformation(remote, TokenUser, b, sizeof(b), &n)
        && EqualSid(((TOKEN_USER *)a)->User.Sid, ((TOKEN_USER *)b)->User.Sid);
}

// Separate installation, version, login session and explicit endpoint overrides.
static ULONGLONG hashText(ULONGLONG h, const wchar_t *s) {
    do { h = (h ^ *s) * 1099511628211ULL; } while (*s++);
    return h;
}

// Elect a single cold starter *before* consuming any input. The worker inherits
// the lease so a slow Node startup outliving the command cannot cause a stampede.
// Windows releases it on worker exit, including a failed import or a crash.
static HANDLE connectWorker(const wchar_t *address, const wchar_t *name, SECURITY_ATTRIBUTES *sa) {
    ULONGLONG start = GetTickCount64();
    do {
        HANDLE pipe = CreateFileW(address, GENERIC_READ | GENERIC_WRITE, 0, NULL, OPEN_EXISTING,
            SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, NULL);
        if (pipe != INVALID_HANDLE_VALUE) return pipe;
        DWORD error = GetLastError();
        if (error == ERROR_FILE_NOT_FOUND) {
            HANDLE lease = CreateEventW(sa, TRUE, FALSE, name);
            if (!lease) return INVALID_HANDLE_VALUE;
            if (GetLastError() != ERROR_ALREADY_EXISTS) return NULL; // Launch with the inherited lease.
            CloseHandle(lease);
            Sleep(5);
        } else if (error == ERROR_PIPE_BUSY) {
            // The previous connection consumed the next listening pipe instance.
            WaitNamedPipeW(address, 25);
        } else return INVALID_HANDLE_VALUE;
    } while (GetTickCount64() - start < 460);
    return INVALID_HANDLE_VALUE;
}

static DWORD WINAPI run(void *script) {
    wchar_t name[96], address[128];
    const wchar_t *keys[] = { L"RABIROUTE_MANAGER_URL", L"RABI_MANAGER_URL", L"RABI_CODEX_MANAGER_URL", L"GATEWAY_MANAGER_URL",
        L"RABI_WORKBUDDY_LOG_DIR", L"RABIROUTE_HOST_EXE", L"RABIROUTE_MANAGER_ENDPOINT_FILE", L"RABIROUTE_HOST_EXECUTABLE", L"RABI_AGENT_TYPE", L"LOCALAPPDATA", L"CODEX_HOME", L"WORKBUDDY_HOME", L"SKILL_INJECT_DISABLE", L"SKILL_INJECT_MAX", L"SKILL_INJECT_DESC_LEN", L"SKILL_INJECT_LOG" };
    DWORD session = 0, n;
    WIN32_FILE_ATTRIBUTE_DATA info;
    ULONGLONG scope = hashText(14695981039346656037ULL, script);
    if (!GetFileAttributesExW(script, GetFileExInfoStandard, &info)) return 1;
    scope ^= ((ULONGLONG)info.ftLastWriteTime.dwHighDateTime << 32) | info.ftLastWriteTime.dwLowDateTime;
    if (wcscpy_s(worker, ARRAYSIZE(worker), script)) return 1;
    wchar_t *leaf = wcsrchr(worker, L'\\');
    if (!leaf) return 1;
    leaf[1] = 0;
    if (wcscat_s(worker, ARRAYSIZE(worker), L"windows-hook-worker.mjs")) return 1;
    if (!GetFileAttributesExW(worker, GetFileExInfoStandard, &info)) return 1;
    scope *= 1099511628211ULL;
    scope ^= ((ULONGLONG)info.ftLastWriteTime.dwHighDateTime << 32) | info.ftLastWriteTime.dwLowDateTime;
    for (DWORD i=0; i<ARRAYSIZE(keys); i++) {
        search[0] = 0;
        if (GetEnvironmentVariableW(keys[i], search, ARRAYSIZE(search)) >= ARRAYSIZE(search)) return 1;
        scope = hashText(scope, search);
    }
    ProcessIdToSessionId(GetCurrentProcessId(), &session);
    swprintf_s(name, ARRAYSIZE(name), L"rabi-hook-%lx-%llx", session, scope);
    swprintf_s(address, ARRAYSIZE(address), L"\\\\.\\pipe\\%ls", name);
    SECURITY_ATTRIBUTES sa = { sizeof(sa), NULL, TRUE };
    HANDLE pipe = connectWorker(address, name, &sa);
    if (pipe == INVALID_HANDLE_VALUE) return 1;
    if (pipe) {
        if (!sameUser(pipe)) return 1;
        char buffer[16384];
        DWORD written;
        // Pass the original deadline across IPC. Queued callbacks must not
        // begin new work after the foreground launcher has already returned.
        int header = sprintf_s(buffer, sizeof(buffer), "%llu\n", deadlineMs);
        if (header <= 0 || !WriteFile(pipe, buffer, header, &written, NULL) || written != (DWORD)header) return 1;
        while (ReadFile(GetStdHandle(STD_INPUT_HANDLE), buffer, sizeof(buffer), &n, NULL) && n) {
            if (!WriteFile(pipe, buffer, n, &written, NULL) || written != n) return 1;
        }
        if (!WriteFile(pipe, "", 1, &written, NULL)) return 1;
        return readReply(pipe);
    }
    // A cold call gives its stdin only to the new worker. The worker can finish after
    // the command has returned, without holding either of the host's output handles.
    HANDLE reader, writer;
    STARTUPINFOW si = { sizeof(si) };
    PROCESS_INFORMATION pi = {0};
    n = GetEnvironmentVariableW(L"PATH", search, ARRAYSIZE(search));
    if (!n || n >= ARRAYSIZE(search)) return 1;
    n = SearchPathW(search, L"node.exe", NULL, ARRAYSIZE(node), node, NULL);
    if (!n || n >= ARRAYSIZE(node)) return 1;
    if (_snwprintf_s(command, ARRAYSIZE(command), _TRUNCATE, L"\"%ls\" \"%ls\" --rabi-worker \"%ls\" %ls %llu", node, worker, (wchar_t *)script, name, deadlineMs) < 0) return 1;
    if (!CreatePipe(&reader, &writer, &sa, 0) || !SetHandleInformation(reader, HANDLE_FLAG_INHERIT, 0)) return 1;
    si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
    si.hStdOutput = writer;
    si.hStdError = CreateFileW(L"NUL", GENERIC_WRITE, FILE_SHARE_WRITE | FILE_SHARE_READ, &sa, OPEN_EXISTING, 0, NULL);
    SetHandleInformation(GetStdHandle(STD_OUTPUT_HANDLE), HANDLE_FLAG_INHERIT, 0);
    SetHandleInformation(GetStdHandle(STD_ERROR_HANDLE), HANDLE_FLAG_INHERIT, 0);
    if (!CreateProcessW(node, command, NULL, NULL, TRUE, CREATE_NO_WINDOW, NULL, NULL, &si, &pi)) return 1;
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    CloseHandle(writer);
    return readReply(reader);
}

// Explicit opt-in for precomputed global text. Never replay a hook result,
// permission decision, session, prompt or project-specific context.
static char json[6 * 65536 + 160];
static DWORD WINAPI readIndex(void *event) {
    wchar_t file[32768], disabled[2];
    static char text[65536];
    DWORD n;
    FILETIME now;
    WIN32_FILE_ATTRIBUTE_DATA data, script;
    if (GetEnvironmentVariableW(L"SKILL_INJECT_DISABLE", disabled, 2) ||
        GetEnvironmentVariableW(L"SKILL_INJECT_MAX", disabled, 2) ||
        GetEnvironmentVariableW(L"SKILL_INJECT_DESC_LEN", disabled, 2)) return 0;
    if (_snwprintf_s(file, ARRAYSIZE(file), _TRUNCATE, L"%ls.index", entry) < 0 ||
        !GetFileAttributesExW(file, GetFileExInfoStandard, &data) ||
        !GetFileAttributesExW(entry, GetFileExInfoStandard, &script) ||
        CompareFileTime(&data.ftLastWriteTime, &script.ftLastWriteTime) < 0 ||
        data.nFileSizeHigh || !data.nFileSizeLow || data.nFileSizeLow > sizeof(text)) return 0;
    GetSystemTimeAsFileTime(&now);
    ULARGE_INTEGER then = {data.ftLastWriteTime.dwLowDateTime, data.ftLastWriteTime.dwHighDateTime};
    ULARGE_INTEGER current = {now.dwLowDateTime, now.dwHighDateTime};
    if (current.QuadPart - then.QuadPart > 864000000000ULL) return 0;
    HANDLE h = CreateFileW(file, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_DELETE, NULL,
        OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (h == INVALID_HANDLE_VALUE || !ReadFile(h, text, sizeof(text), &n, NULL) || n != data.nFileSizeLow) return 0;
    int pos = sprintf_s(json, sizeof(json),
        "{\"continue\":true,\"hookSpecificOutput\":{\"hookEventName\":\"%ls\",\"additionalContext\":\"", (wchar_t *)event);
    if (pos < 0) return 0;
    for (DWORD i = 0; i < n; ++i) {
        unsigned char c = text[i];
        if (c < 32 || c == '"' || c == '\\') pos += sprintf_s(json + pos, 7, "\\u%04x", (unsigned)c);
        else json[pos++] = c;
    }
    memcpy(json + pos, "\"}}\n", 4);
    return pos + 4;
}

int wmain(int argc, wchar_t **argv) {
    BOOL index = argc == 4 && !wcscmp(argv[2], L"--static-context") &&
        (!wcscmp(argv[3], L"SessionStart") || !wcscmp(argv[3], L"UserPromptSubmit"));
    if ((!index && argc != 2) || wcschr(argv[1], L'"')) return 1;
    for (wchar_t *p = argv[1]; *p; p++) if (*p == L'/') *p = L'\\';
    DWORD length = GetFullPathNameW(argv[1], ARRAYSIZE(entry), entry, NULL);
    if (!length || length >= ARRAYSIZE(entry)) return 1;
    FILETIME start, end, kernel, user, now;
    DWORD wait = index ? 380 : 460;
    GetSystemTimeAsFileTime(&now);
    ULARGE_INTEGER to = {now.dwLowDateTime, now.dwHighDateTime};
    if (GetProcessTimes(GetCurrentProcess(), &start, &end, &kernel, &user)) {
        ULARGE_INTEGER from = {start.dwLowDateTime, start.dwHighDateTime};
        ULONGLONG elapsed = to.QuadPart > from.QuadPart ? (to.QuadPart - from.QuadPart) / 10000 : 0;
        // Deduct process startup. A late start can still complete a short IPC
        // exchange without consuming the remainder of the host's one second.
        wait = elapsed < wait ? wait - (DWORD)elapsed : 0;
        if (wait < 80 && elapsed < 800) wait = 80;
    }
    // Reserve a final write window before the hard foreground deadline.
    deadlineMs = to.QuadPart / 10000 - 11644473600000ULL + (wait > 25 ? wait - 25 : 0);
    HANDLE cache = index ? CreateThread(NULL, 0, readIndex, argv[3], 0, NULL) : NULL;
    HANDLE task = CreateThread(NULL, 0, run, entry, 0, NULL);
    DWORD status = 1;
    if (!task || WaitForSingleObject(task, wait) != WAIT_OBJECT_0 ||
        !GetExitCodeThread(task, &status) || status) {
        DWORD bytes, sent;
        if (cache && WaitForSingleObject(cache, 45) == WAIT_OBJECT_0 &&
            GetExitCodeThread(cache, &bytes) && bytes && bytes <= sizeof(json))
            WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), json, bytes, &sent, NULL);
        return 0;
    }
    DWORD written;
    if (size) WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), output, size, &written, NULL);
    return 0;
}
