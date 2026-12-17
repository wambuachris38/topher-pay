package com.topherpay.app

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme {
                Surface(modifier = Modifier.fillMaxSize()) {
                    TopherPayApp()
                }
            }
        }
    }
}

@Composable
fun TopherPayApp() {
    var role by remember { mutableStateOf<String?>(null) }
    var merchantApproved by remember { mutableStateOf(false) }
    var amount by remember { mutableStateOf("") }
    var phone by remember { mutableStateOf("") }
    var note by remember { mutableStateOf("") }
    var message by remember { mutableStateOf("") }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        Text("Topher Pay", style = MaterialTheme.typography.headlineLarge,
            fontWeight = FontWeight.Bold)
        Text("Simple payment requests for your business.")

        if (role == null) {
            Text("Choose how you want to use Topher Pay",
                style = MaterialTheme.typography.titleMedium)
            Button(onClick = { role = "Merchant" }, modifier = Modifier.fillMaxWidth()) {
                Text("I am a merchant")
            }
            Button(onClick = { role = "Customer" }, modifier = Modifier.fillMaxWidth()) {
                Text("I am a customer")
            }
        } else {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Account: $role", fontWeight = FontWeight.SemiBold)
                Button(onClick = { role = null; message = "" }) { Text("Switch") }
            }

            if (role == "Merchant") {
                Card(colors = CardDefaults.cardColors(
                    containerColor = MaterialTheme.colorScheme.secondaryContainer
                )) {
                    Column(Modifier.padding(16.dp)) {
                        Text("Merchant verification")
                        Text(if (merchantApproved)
                            "Your merchant account is approved."
                        else
                            "Merchant accounts require approval before live payment collection.")
                        if (!merchantApproved) {
                            Button(onClick = { message = "Demo only: approval request noted on this device." }) {
                                Text("Request approval (demo)")
                            }
                        }
                    }
                }

                Text("Create a payment request", style = MaterialTheme.typography.titleLarge)
                OutlinedTextField(
                    value = amount, onValueChange = { amount = it },
                    label = { Text("Amount (KES)") }, modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = phone, onValueChange = { phone = it },
                    label = { Text("Customer M-Pesa number") }, modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = note, onValueChange = { note = it },
                    label = { Text("Payment description") }, modifier = Modifier.fillMaxWidth()
                )
                Button(
                    onClick = {
                        message = if (!merchantApproved) {
                            "Your merchant account must be approved first."
                        } else if (amount.isBlank() || phone.isBlank()) {
                            "Enter an amount and customer phone number."
                        } else {
                            "Demo request created. No M-Pesa payment has been sent."
                        }
                    },
                    modifier = Modifier.fillMaxWidth()
                ) { Text("Create payment request") }
            } else {
                Text("Customer home", style = MaterialTheme.typography.titleLarge)
                Text("Payment requests sent by merchants will appear here when the secure backend is connected.")
            }

            if (message.isNotBlank()) {
                Spacer(Modifier.height(4.dp))
                Text(message, color = MaterialTheme.colorScheme.primary)
            }
        }

        Text("M-Pesa integration is not active in this prototype. Never pay based only on a screenshot; verify payment status through the official transaction confirmation.")
    }
}
