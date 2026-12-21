package com.topherpay.app

import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.Executors

private data class SessionTokens(val accessToken: String, val refreshToken: String)
@Volatile private var activeSession: SessionTokens? = null
private val sessionLock = Any()

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme {
                var token by remember { mutableStateOf<String?>(null) }
                var refreshToken by remember { mutableStateOf<String?>(null) }
                var email by remember { mutableStateOf("") }
                Surface(Modifier.fillMaxSize()) {
                    if (token == null || refreshToken == null) {
                        AuthScreen { e, access, refresh ->
                            email = e
                            activeSession = SessionTokens(access, refresh)
                            token = access
                            refreshToken = refresh
                        }
                    } else {
                        AppHome(email, token!!, refreshToken!!,
                            onSessionRefreshed = { access, refresh ->
                                main.post { token = access; refreshToken = refresh }
                            },
                            onSignOut = {
                                activeSession = null
                                token = null
                                refreshToken = null
                                email = ""
                            })
                    }
                }
            }
        }
    }
}

private val io = Executors.newFixedThreadPool(2)
private val main = Handler(Looper.getMainLooper())
private fun strong(p: String) = p.length >= 8 && p.any { it.isUpperCase() } &&
    p.any { it.isLowerCase() } && p.any { it.isDigit() } &&
    p.any { !it.isLetterOrDigit() && !it.isWhitespace() }

private fun request(path: String, method: String = "GET", token: String? = null, body: JSONObject? = null): JSONObject {
    val url = URL(BuildConfig.API_BASE_URL.trimEnd('/') + path)
    val c = (url.openConnection() as HttpURLConnection).apply {
        requestMethod = method
        connectTimeout = 15000
        readTimeout = 15000
        setRequestProperty("Content-Type", "application/json")
        if (token != null) setRequestProperty("Authorization", "Bearer $token")
        if (body != null) doOutput = true
    }
    if (body != null) c.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
    val code = c.responseCode
    val stream = if (code in 200..299) c.inputStream else c.errorStream
    val raw = stream?.bufferedReader()?.use { it.readText() } ?: "{}"
    c.disconnect()
    val result = JSONObject(raw)
    if (code !in 200..299) throw IllegalStateException(result.optString("message", result.optString("error", "Request failed ($code)")))
    return result
}

private fun refreshSupabaseSession(refreshToken: String): JSONObject {
    val url = URL(BuildConfig.SUPABASE_URL.trimEnd('/') + "/auth/v1/token?grant_type=refresh_token")
    val c = (url.openConnection() as HttpURLConnection).apply {
        requestMethod = "POST"
        connectTimeout = 15000
        readTimeout = 15000
        doOutput = true
        setRequestProperty("apikey", BuildConfig.SUPABASE_PUBLISHABLE_KEY)
        setRequestProperty("Content-Type", "application/json")
    }
    c.outputStream.use {
        it.write(JSONObject().put("refresh_token", refreshToken).toString().toByteArray(Charsets.UTF_8))
    }
    val code = c.responseCode
    val stream = if (code in 200..299) c.inputStream else c.errorStream
    val raw = stream?.bufferedReader()?.use { it.readText() } ?: "{}"
    c.disconnect()
    val json = JSONObject(raw)
    if (code !in 200..299) {
        throw IllegalStateException(json.optString("message", json.optString("msg", "Session expired. Please sign in again.")))
    }
    if (json.optString("access_token").isBlank() || json.optString("refresh_token").isBlank()) {
        throw IllegalStateException("Session refresh did not return valid credentials. Please sign in again.")
    }
    return json
}

private fun authenticatedRequest(
    path: String,
    method: String = "GET",
    token: String,
    refreshToken: String,
    body: JSONObject? = null,
    onSessionRefreshed: (String, String) -> Unit
): JSONObject {
    // Reuse a newer session if another request has already refreshed it.
    val current = synchronized(sessionLock) {
        activeSession ?: SessionTokens(token, refreshToken)
    }
    try {
        return request(path, method, current.accessToken, body)
    } catch (first: Exception) {
        if (first.message != "INVALID_TOKEN") throw first
        // Serialize refreshes: Supabase rotates refresh tokens, so parallel refresh
        // attempts with the same old token can invalidate one another.
        val updated = synchronized(sessionLock) {
            val latest = activeSession ?: current
            if (latest.accessToken != current.accessToken) {
                latest
            } else {
                val refreshed = refreshSupabaseSession(latest.refreshToken)
                SessionTokens(
                    refreshed.getString("access_token"),
                    refreshed.getString("refresh_token")
                ).also { activeSession = it }
            }
        }
        main.post { onSessionRefreshed(updated.accessToken, updated.refreshToken) }
        return request(path, method, updated.accessToken, body)
    }
}

@Composable
private fun AuthScreen(onSignedIn: (String, String, String) -> Unit) {
    var signup by remember { mutableStateOf(false) }
    var forgotPassword by remember { mutableStateOf(false) }
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var showPassword by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("Sign in or create your Topher Pay account.") }
    var busy by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(24.dp), verticalArrangement = Arrangement.Center) {
        Text("Topher Pay", style = MaterialTheme.typography.headlineLarge, fontWeight = FontWeight.Bold)
        Text("Simple and secure M-Pesa payment requests.")
        Spacer(Modifier.height(24.dp))
        Text(if (forgotPassword) "Reset your password" else if (signup) "Create account" else "Welcome back", style = MaterialTheme.typography.titleLarge)
        OutlinedTextField(email, { email = it.trim() }, label = { Text("Email address") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
        if (!forgotPassword) OutlinedTextField(password, { password = it }, label = { Text("Password") }, visualTransformation = if (showPassword) androidx.compose.ui.text.input.VisualTransformation.None else PasswordVisualTransformation(), trailingIcon = { TextButton(onClick = { showPassword = !showPassword }) { Text(if (showPassword) "Hide" else "Show") } }, modifier = Modifier.fillMaxWidth(), singleLine = true)
        if (signup) Text("Use 8+ characters with uppercase, lowercase, a number and a special character.", style = MaterialTheme.typography.bodySmall)
        if (forgotPassword) Text("We will email you a secure password-reset link.", style = MaterialTheme.typography.bodySmall)
        Spacer(Modifier.height(12.dp))
        Button(enabled = !busy, modifier = Modifier.fillMaxWidth(), onClick = {
            if (!email.contains("@")) message = "Enter a valid email address."
            else if (signup && !strong(password)) message = "Password does not meet the requirements."
            else if (!forgotPassword && password.isBlank()) message = "Enter your password."
            else {
                busy = true; message = "Connecting securely..."
                io.execute {
                    try {
                        val base = BuildConfig.SUPABASE_URL.trimEnd('/')
                        val path = when { forgotPassword -> "/auth/v1/recover?redirect_to=" + URLEncoder.encode("https://topher-pay-admin.onrender.com", "UTF-8"); signup -> "/auth/v1/signup"; else -> "/auth/v1/token?grant_type=password" }
                        val c = (URL(base + path).openConnection() as HttpURLConnection).apply {
                            requestMethod = "POST"; connectTimeout = 15000; readTimeout = 15000; doOutput = true
                            setRequestProperty("apikey", BuildConfig.SUPABASE_PUBLISHABLE_KEY)
                            setRequestProperty("Content-Type", "application/json")
                        }
                        val payload = JSONObject().put("email", email)
                        if (!forgotPassword) payload.put("password", password)
                        c.outputStream.use { it.write(payload.toString().toByteArray()) }
                        val code = c.responseCode
                        val stream = if (code in 200..299) c.inputStream else c.errorStream
                        val json = JSONObject(stream.bufferedReader().use { it.readText() }); c.disconnect()
                        val token = json.optString("access_token")
                        val refresh = json.optString("refresh_token")
                        val msg = if (code !in 200..299) json.optString("msg", json.optString("message", "Authentication failed."))
                            else if (forgotPassword) "If an account exists for this email, Supabase has sent a password-reset link. Check your inbox and spam folder."
                            else if (signup && token.isBlank()) "Check your email to confirm your account, then sign in."
                            else if (signup) "Account created. Sign in to continue."
                            else if (token.isBlank() || refresh.isBlank()) "Sign-in did not return a complete session. Please sign in again."
                            else "Signed in."
                        main.post {
                            busy = false; message = msg
                            if (!signup && !forgotPassword && token.isNotBlank() && refresh.isNotBlank()) onSignedIn(email, token, refresh)
                        }
                    } catch (e: Exception) { main.post { busy = false; message = e.message ?: "Connection failed." } }
                }
            }
        }) { Text(if (busy) "Please wait..." else if (forgotPassword) "Send reset link" else if (signup) "Create account" else "Sign in") }
        if (!signup && !forgotPassword) TextButton(onClick = { forgotPassword = true; message = "Enter your account email to receive a reset link." }, modifier = Modifier.fillMaxWidth()) { Text("Forgot password?") }
        if (forgotPassword) TextButton(onClick = { forgotPassword = false; message = "Return to sign in." }, modifier = Modifier.fillMaxWidth()) { Text("Back to sign in") }
        if (!forgotPassword) TextButton(onClick = { signup = !signup; message = if (signup) "Create a new account." else "Sign in to your account." }, modifier = Modifier.fillMaxWidth()) {
            Text(if (signup) "Already registered? Sign in" else "New? Create an account")
        }
        Text(message, color = MaterialTheme.colorScheme.primary)
        Spacer(Modifier.height(12.dp))
        Text("Merchant registration requires approval. Live M-Pesa collection is not enabled in this build.", style = MaterialTheme.typography.bodySmall)
    }
}

@Composable
private fun AppHome(email: String, token: String, refreshToken: String,
                    onSessionRefreshed: (String, String) -> Unit, onSignOut: () -> Unit) {
    var profile by remember { mutableStateOf<JSONObject?>(null) }
    var merchants by remember { mutableStateOf<JSONArray?>(null) }
    var merchantPayments by remember { mutableStateOf<JSONArray?>(null) }
    var availableMerchants by remember { mutableStateOf<JSONArray?>(null) }
    var selectedMerchantId by remember { mutableStateOf("") }
    var selectedMerchantName by remember { mutableStateOf("Choose an approved merchant") }
    var merchantMenuExpanded by remember { mutableStateOf(false) }
    var paymentAmount by remember { mutableStateOf("") }
    var paymentPhone by remember { mutableStateOf("") }
    var paymentDescription by remember { mutableStateOf("Topher Pay purchase") }
    var paymentId by remember { mutableStateOf("") }
    var paymentInstructions by remember { mutableStateOf("") }
    var receiptCode by remember { mutableStateOf("") }
    var paymentStatus by remember { mutableStateOf("") }
    var paymentBusy by remember { mutableStateOf(false) }
    var adminQueue by remember { mutableStateOf<JSONArray?>(null) }
    var adminOverview by remember { mutableStateOf<JSONObject?>(null) }
    var business by remember { mutableStateOf("") }
    var contact by remember { mutableStateOf("") }
    var phone by remember { mutableStateOf("") }
    var kind by remember { mutableStateOf("pochi") }
    var destination by remember { mutableStateOf("") }
    var notes by remember { mutableStateOf("") }
    var status by remember { mutableStateOf("Loading your account...") }
    var busy by remember { mutableStateOf(false) }
    fun load() {
        busy = true
        io.execute {
            try {
                val p = authenticatedRequest("/api/me", token = token, refreshToken = refreshToken, onSessionRefreshed = onSessionRefreshed).optJSONObject("profile")
                val m = authenticatedRequest("/api/merchants/mine", token = token, refreshToken = refreshToken, onSessionRefreshed = onSessionRefreshed).optJSONArray("merchants")
                val hasApprovedMerchant = m != null && (0 until m.length()).any { m.optJSONObject(it)?.optString("status") == "approved" }
                val merchantActivity = if (hasApprovedMerchant) {
                    authenticatedRequest("/api/merchant/payments", token = token, refreshToken = refreshToken, onSessionRefreshed = onSessionRefreshed).optJSONArray("payments")
                } else JSONArray()
                val available = authenticatedRequest("/api/merchants/available", token = token, refreshToken = refreshToken, onSessionRefreshed = onSessionRefreshed).optJSONArray("merchants")
                var overview: JSONObject? = null
                var queue: JSONArray? = null
                if (p?.optString("role") == "admin") {
                    overview = authenticatedRequest("/api/admin/overview", token = token, refreshToken = refreshToken, onSessionRefreshed = onSessionRefreshed)
                    queue = authenticatedRequest("/api/admin/merchants", token = token, refreshToken = refreshToken, onSessionRefreshed = onSessionRefreshed).optJSONArray("merchants")
                }
                main.post { profile = p; merchants = m; merchantPayments = merchantActivity; availableMerchants = available; adminOverview = overview; adminQueue = queue; status = "Account information loaded."; busy = false }
            } catch (e: Exception) { main.post { status = e.message ?: "Could not load account."; busy = false } }
        }
    }
    LaunchedEffect(token) { load() }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp)) {
        Text("Topher Pay", style = MaterialTheme.typography.headlineLarge, fontWeight = FontWeight.Bold)
        Text("Welcome, $email")
        Text("Account role: ${profile?.optString("role") ?: "loading"}")
        Spacer(Modifier.height(16.dp))
        Divider()
        Spacer(Modifier.height(18.dp))
        val approvedOwned = merchants?.let { arr ->
            (0 until arr.length()).map { arr.getJSONObject(it) }.filter { it.optString("status") == "approved" }
        } ?: emptyList()
        if (approvedOwned.isNotEmpty()) {
            Text("Merchant dashboard", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            Text("Your approved business account${if (approvedOwned.size > 1) "s" else ""}")
            approvedOwned.forEach { owned ->
                val merchantId = owned.optString("id")
                val activity = merchantPayments
                val rows = activity?.let { arr ->
                    (0 until arr.length()).map { arr.getJSONObject(it) }.filter { it.optString("merchant_id") == merchantId }
                } ?: emptyList()
                val completed = rows.filter { it.optString("status") == "succeeded" }
                val totalReceived = completed.sumOf { it.optDouble("amount_kes", 0.0) }
                Card(Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(owned.optString("business_name"), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                        Text("Status: APPROVED", color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.SemiBold)
                        Text("Collection method: ${owned.optString("collection_type").uppercase()}")
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Column {
                                Text("Successful payments", style = MaterialTheme.typography.bodySmall)
                                Text(completed.size.toString(), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                            }
                            Column {
                                Text("Confirmed total", style = MaterialTheme.typography.bodySmall)
                                Text("KES ${"%.2f".format(totalReceived)}", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                            }
                        }
                        Divider()
                        Text("Recent payment activity", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                        if (rows.isEmpty()) {
                            Text("No payment requests have been recorded for this business yet.")
                        } else {
                            rows.take(10).forEach { payment ->
                                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text("KES ${"%.2f".format(payment.optDouble("amount_kes", 0.0))} • ${payment.optString("status").replaceFirstChar { it.uppercase() }}", fontWeight = FontWeight.SemiBold)
                                    Text(payment.optString("description"), style = MaterialTheme.typography.bodySmall)
                                    val receipt = payment.optString("mpesa_receipt_number").ifBlank { payment.optString("customer_submitted_receipt") }
                                    if (receipt.isNotBlank()) Text("Receipt: $receipt", style = MaterialTheme.typography.bodySmall)
                                    val phoneDigits = payment.optString("customer_phone").filter { it.isDigit() }
                                    if (phoneDigits.isNotBlank()) Text("Customer: ••••${phoneDigits.takeLast(4)}", style = MaterialTheme.typography.bodySmall)
                                }
                                Divider()
                            }
                        }
                    }
                }
                Spacer(Modifier.height(8.dp))
            }
            OutlinedButton(enabled = !busy, onClick = { load() }, modifier = Modifier.fillMaxWidth()) {
                Text(if (busy) "Refreshing..." else "Refresh merchant dashboard")
            }
            Spacer(Modifier.height(12.dp))
        }
        Text("Pay a merchant", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
        Text("Choose an approved merchant and pay directly to their registered M-Pesa destination.")
        Box {
            OutlinedButton(onClick = { merchantMenuExpanded = true }, modifier = Modifier.fillMaxWidth()) {
                Text(selectedMerchantName)
            }
            DropdownMenu(expanded = merchantMenuExpanded, onDismissRequest = { merchantMenuExpanded = false }) {
                val choices = availableMerchants
                if (choices != null) {
                    (0 until choices.length()).forEach { index ->
                        val item = choices.getJSONObject(index)
                        DropdownMenuItem(
                            text = { Text(item.optString("business_name") + " • " + item.optString("collection_type").uppercase()) },
                            onClick = {
                                selectedMerchantId = item.optString("id")
                                selectedMerchantName = item.optString("business_name")
                                merchantMenuExpanded = false
                            }
                        )
                    }
                }
            }
        }
        OutlinedTextField(paymentAmount, { paymentAmount = it.filter(Char::isDigit) },
            label = { Text("Amount (KES)") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
        OutlinedTextField(paymentPhone, { paymentPhone = it.filter { ch -> ch.isDigit() }.take(12) },
            label = { Text("Your M-Pesa number (2547XXXXXXXX)") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
        OutlinedTextField(paymentDescription, { paymentDescription = it.take(120) },
            label = { Text("What are you paying for?") }, modifier = Modifier.fillMaxWidth())
        Button(enabled = !paymentBusy, modifier = Modifier.fillMaxWidth(), onClick = {
            val amount = paymentAmount.toIntOrNull()
            if (selectedMerchantId.isBlank()) paymentStatus = "Choose an approved merchant first."
            else if (amount == null || amount < 1) paymentStatus = "Enter a valid whole KES amount."
            else if (!Regex("^254[0-9]{9}$").matches(paymentPhone)) paymentStatus = "Enter your phone in 2547XXXXXXXX format."
            else {
                paymentBusy = true
                paymentStatus = "Creating payment instructions..."
                io.execute {
                    try {
                        val result = authenticatedRequest(
                            "/api/payments/requests", "POST", token, refreshToken,
                            JSONObject().put("merchantId", selectedMerchantId).put("amountKes", amount)
                                .put("customerPhone", paymentPhone).put("description", paymentDescription),
                            onSessionRefreshed
                        )
                        val payment = result.getJSONObject("payment")
                        main.post {
                            paymentId = payment.optString("id")
                            paymentInstructions = payment.optString("payment_instructions")
                            paymentStatus = "Payment request created. Follow the instructions below."
                            receiptCode = ""
                            paymentBusy = false
                        }
                    } catch (e: Exception) {
                        main.post { paymentStatus = e.message ?: "Could not create payment request."; paymentBusy = false }
                    }
                }
            }
        }) { Text(if (paymentBusy) "Please wait..." else "Create payment instructions") }
        if (paymentInstructions.isNotBlank()) {
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(14.dp)) {
                    Text("How to pay", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                    Text(paymentInstructions)
                    Text("After paying in M-Pesa, enter the receipt code below.")
                    OutlinedTextField(receiptCode, { receiptCode = it.uppercase().filter { ch -> ch.isLetterOrDigit() }.take(16) },
                        label = { Text("M-Pesa receipt code") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                    Button(enabled = !paymentBusy && receiptCode.length >= 8, onClick = {
                        paymentBusy = true
                        io.execute {
                            try {
                                val result = authenticatedRequest(
                                    "/api/payments/requests/$paymentId/receipt", "POST", token, refreshToken,
                                    JSONObject().put("receiptCode", receiptCode), onSessionRefreshed
                                )
                                main.post {
                                    paymentStatus = result.optString("message",
                                        if (result.optBoolean("verified")) "Payment verified successfully." else "Receipt received; awaiting verification.")
                                    paymentBusy = false
                                }
                            } catch (e: Exception) {
                                main.post { paymentStatus = e.message ?: "Receipt submission failed."; paymentBusy = false }
                            }
                        }
                    }) { Text("Submit receipt") }
                    OutlinedButton(enabled = !paymentBusy, onClick = {
                        paymentBusy = true
                        io.execute {
                            try {
                                val result = authenticatedRequest(
                                    "/api/payments/requests/$paymentId", token = token, refreshToken = refreshToken,
                                    onSessionRefreshed = onSessionRefreshed
                                )
                                val p = result.optJSONObject("payment")
                                main.post {
                                    paymentStatus = "Payment status: " + (p?.optString("status") ?: "unknown")
                                    paymentBusy = false
                                }
                            } catch (e: Exception) {
                                main.post { paymentStatus = e.message ?: "Could not check payment status."; paymentBusy = false }
                            }
                        }
                    }) { Text("Check payment status") }
                }
            }
        }
        if (paymentStatus.isNotBlank()) Text(paymentStatus, color = MaterialTheme.colorScheme.primary)
        Text("Pochi payments require merchant verification. Till and Paybill payments remain pending until a Safaricom confirmation is received.", style = MaterialTheme.typography.bodySmall)
        Spacer(Modifier.height(18.dp))
        Divider()
        Spacer(Modifier.height(18.dp))
        Text("Merchant registration", style = MaterialTheme.typography.titleLarge)
        OutlinedTextField(business, { business = it }, label = { Text("Business name") }, modifier = Modifier.fillMaxWidth())
        OutlinedTextField(contact, { contact = it }, label = { Text("Contact person") }, modifier = Modifier.fillMaxWidth())
        OutlinedTextField(phone, { phone = it }, label = { Text("Contact phone (e.g. 2547...)") }, modifier = Modifier.fillMaxWidth())
        Text("Collection method", style = MaterialTheme.typography.labelLarge)
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            listOf("pochi" to "Pochi", "till" to "Till", "paybill" to "Paybill").forEach { (v, label) ->
                FilterChip(selected = kind == v, onClick = { kind = v }, label = { Text(label) })
            }
        }
        OutlinedTextField(destination, { destination = it }, label = { Text(when(kind) { "pochi" -> "Pochi M-Pesa phone number"; "till" -> "Till number"; else -> "Paybill number" }) }, modifier = Modifier.fillMaxWidth())
        Spacer(Modifier.height(8.dp))
        Button(enabled = !busy, modifier = Modifier.fillMaxWidth(), onClick = {
            if (business.isBlank() || contact.isBlank() || phone.isBlank() || destination.isBlank()) status = "Complete all merchant application fields."
            else {
                busy = true; status = "Submitting merchant application..."
                io.execute {
                    try {
                        authenticatedRequest("/api/merchants", "POST", token, refreshToken, JSONObject()
                            .put("businessName", business).put("contactName", contact).put("contactPhone", phone)
                            .put("collectionType", kind).put("destination", destination), onSessionRefreshed)
                        main.post { status = "Application submitted as a draft. Refresh after submission."; business = ""; contact = ""; phone = ""; destination = ""; load() }
                    } catch (e: Exception) { main.post { busy = false; status = e.message ?: "Application failed." } }
                }
            }
        }) { Text("Submit merchant application") }
        Spacer(Modifier.height(14.dp))
        Text("Your merchant applications", style = MaterialTheme.typography.titleMedium)
        Button(enabled = !busy, onClick = { load() }) { Text("Refresh status") }
        merchants?.let { arr -> if (arr.length() == 0) Text("No applications yet.") else (0 until arr.length()).forEach { i ->
            val item = arr.getJSONObject(i)
            Text("${item.optString("business_name")} • ${item.optString("collection_type")} • ${item.optString("status")}")
        } }
        if (profile?.optString("role") == "admin") {
            Spacer(Modifier.height(24.dp))
            Divider()
            Text("Administrator dashboard", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            adminOverview?.let { Text("Users: ${it.optInt("users")}   Merchants: ${it.optInt("merchants")}   Payment requests: ${it.optInt("paymentRequests")}") }
            Text("Merchant review queue", style = MaterialTheme.typography.titleMedium)
            adminQueue?.let { arr -> (0 until arr.length()).forEach { i ->
                val item = arr.getJSONObject(i)
                val id = item.optString("id")
                Text("${item.optString("business_name")} • ${item.optString("collection_type")} • ${item.optString("status")}")
                Text("Contact: ${item.optString("contact_name")} / ${item.optString("contact_phone")}")
                OutlinedTextField(notes, { notes = it }, label = { Text("Review note") }, modifier = Modifier.fillMaxWidth())
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    listOf("approved" to "Approve", "needs_information" to "Request info", "rejected" to "Reject", "suspended" to "Suspend").forEach { (s, label) ->
                        TextButton(enabled = !busy, onClick = {
                            busy = true
                            io.execute { try {
                                authenticatedRequest("/api/admin/merchants/$id/review", "PATCH", token, refreshToken,
                                    JSONObject().put("status", s).put("notes", notes), onSessionRefreshed)
                                main.post { status = "Merchant review saved."; notes = ""; load() }
                            } catch (e: Exception) { main.post { busy = false; status = e.message ?: "Review failed." } } }
                        }) { Text(label) }
                    }
                }
                Divider()
            } }
            Text("Payments are disabled. No customer can be charged from this dashboard yet.")
        }
        Spacer(Modifier.height(12.dp))
        Text(status, color = MaterialTheme.colorScheme.primary)
        Spacer(Modifier.height(12.dp))
        OutlinedButton(onClick = onSignOut, modifier = Modifier.fillMaxWidth()) { Text("Sign out") }
    }
}
