package com.topherpay.app

import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme {
                Surface(modifier = Modifier.fillMaxSize()) {
                    var signedIn by remember { mutableStateOf(false) }
                    var signedInEmail by remember { mutableStateOf("") }
                    if (signedIn) {
                        TopherPayHomeScreen(
                            email = signedInEmail,
                            onSignOut = { signedIn = false; signedInEmail = "" }
                        )
                    } else {
                        TopherPayAuthScreen(
                            onSignedIn = { email ->
                                signedInEmail = email
                                signedIn = true
                            }
                        )
                    }
                }
            }
        }
    }
}

private val authExecutor = Executors.newSingleThreadExecutor()
private val mainHandler = Handler(Looper.getMainLooper())

private fun isStrongPassword(password: String): Boolean {
    return password.length >= 8 &&
        password.any { it.isUpperCase() } &&
        password.any { it.isLowerCase() } &&
        password.any { it.isDigit() } &&
        password.any { !it.isLetterOrDigit() && !it.isWhitespace() }
}

private fun supabaseAuth(
    email: String,
    password: String,
    signUp: Boolean,
    callback: (String, Boolean) -> Unit
) {
    authExecutor.execute {
        try {
            val baseUrl = BuildConfig.SUPABASE_URL.trim().trimEnd('/')
            val publishableKey = BuildConfig.SUPABASE_PUBLISHABLE_KEY.trim()
            if (!baseUrl.startsWith("https://") || publishableKey.isBlank()) {
                mainHandler.post {
                    callback("App configuration is incomplete. Check the Supabase configuration.", false)
                }
                return@execute
            }

            val endpoint = if (signUp) "$baseUrl/auth/v1/signup" else "$baseUrl/auth/v1/token?grant_type=password"
            val connection = (URL(endpoint).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 15000
                readTimeout = 15000
                doOutput = true
                setRequestProperty("apikey", publishableKey)
                setRequestProperty("Content-Type", "application/json")
            }
            val body = JSONObject().put("email", email).put("password", password).toString()
            connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            val code = connection.responseCode
            val stream = if (code in 200..299) connection.inputStream else connection.errorStream
            val response = stream.bufferedReader().use { it.readText() }
            connection.disconnect()

            val json = JSONObject(response)
            val accessToken = json.optString("access_token")
            val message = when {
                code !in 200..299 -> json.optString("msg",
                    json.optJSONObject("error")?.optString("message")
                        ?: json.optString("message", "Authentication failed. Check your details and try again."))
                signUp && accessToken.isBlank() ->
                    "Registration submitted. Check your email to confirm your account, then sign in."
                signUp -> "Account created. You can now sign in."
                accessToken.isNotBlank() -> "Signed in successfully."
                else -> "Sign-in response did not include a session. Please try again."
            }
            mainHandler.post { callback(message, !signUp && accessToken.isNotBlank()) }
        } catch (e: Exception) {
            mainHandler.post {
                callback("Could not connect to Supabase. Check your internet connection and try again.", false)
            }
        }
    }
}

@Composable
fun TopherPayAuthScreen(onSignedIn: (String) -> Unit) {
    var isSignUp by remember { mutableStateOf(false) }
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var message by remember { mutableStateOf("Sign in or create your Topher Pay account.") }
    var busy by remember { mutableStateOf(false) }

    Column(
        modifier = Modifier.fillMaxSize().padding(24.dp),
        verticalArrangement = Arrangement.Center
    ) {
        Text("Topher Pay", style = MaterialTheme.typography.headlineLarge, fontWeight = FontWeight.Bold)
        Text("Simple and secure M-Pesa payment requests.")
        Spacer(Modifier.height(24.dp))
        Text(if (isSignUp) "Create account" else "Welcome back", style = MaterialTheme.typography.titleLarge)
        Spacer(Modifier.height(12.dp))
        OutlinedTextField(
            value = email,
            onValueChange = { email = it.trim() },
            label = { Text("Email address") },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true
        )
        Spacer(Modifier.height(10.dp))
        OutlinedTextField(
            value = password,
            onValueChange = { password = it },
            label = { Text("Password") },
            visualTransformation = PasswordVisualTransformation(),
            modifier = Modifier.fillMaxWidth(),
            singleLine = true
        )
        if (isSignUp) {
            Spacer(Modifier.height(6.dp))
            Text(
                "Password requirements: 8+ characters, uppercase, lowercase, number and special character.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.secondary
            )
        }
        Spacer(Modifier.height(16.dp))
        Button(
            onClick = {
                if (email.isBlank() || !email.contains("@")) {
                    message = "Enter a valid email address."
                } else if (isSignUp && !isStrongPassword(password)) {
                    message = "Use at least 8 characters with uppercase, lowercase, a number and a special character."
                } else if (!isSignUp && password.isBlank()) {
                    message = "Enter your password."
                } else {
                    busy = true
                    message = "Connecting securely..."
                    supabaseAuth(email, password, isSignUp) { result, authenticated ->
                        message = result
                        busy = false
                        if (authenticated) onSignedIn(email)
                    }
                }
            },
            enabled = !busy,
            modifier = Modifier.fillMaxWidth()
        ) {
            Text(if (busy) "Please wait..." else if (isSignUp) "Create account" else "Sign in")
        }
        TextButton(
            onClick = {
                isSignUp = !isSignUp
                message = if (isSignUp) "Sign in to your existing account." else "Create a new account with your email."
            },
            modifier = Modifier.fillMaxWidth()
        ) {
            Text(if (isSignUp) "Already registered? Sign in" else "New to Topher Pay? Create an account")
        }
        Spacer(Modifier.height(12.dp))
        Text(message, color = MaterialTheme.colorScheme.primary)
        Spacer(Modifier.height(20.dp))
        Text(
            "Merchant accounts require administrator approval before payment collection. M-Pesa payments are not active in this prototype.",
            style = MaterialTheme.typography.bodySmall
        )
    }
}

@Composable
private fun TopherPayHomeScreen(email: String, onSignOut: () -> Unit) {
    Column(
        modifier = Modifier.fillMaxSize().padding(24.dp),
        verticalArrangement = Arrangement.Center
    ) {
        Text("Topher Pay", style = MaterialTheme.typography.headlineLarge, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(8.dp))
        Text("Welcome!", style = MaterialTheme.typography.headlineMedium)
        Text("Signed in as $email", style = MaterialTheme.typography.bodyMedium)
        Spacer(Modifier.height(28.dp))
        Text("What would you like to do?", style = MaterialTheme.typography.titleLarge)
        Spacer(Modifier.height(14.dp))
        Button(
            onClick = { },
            enabled = false,
            modifier = Modifier.fillMaxWidth()
        ) {
            Text("Request an M-Pesa payment — coming soon")
        }
        Spacer(Modifier.height(10.dp))
        Button(
            onClick = { },
            enabled = false,
            modifier = Modifier.fillMaxWidth()
        ) {
            Text("Register as a merchant — coming soon")
        }
        Spacer(Modifier.height(20.dp))
        Text(
            "Your account is signed in. Merchant applications and payment collection will be enabled after the secure approval workflow is completed.",
            style = MaterialTheme.typography.bodySmall
        )
        Spacer(Modifier.height(20.dp))
        TextButton(onClick = onSignOut, modifier = Modifier.fillMaxWidth()) {
            Text("Sign out")
        }
    }
}
