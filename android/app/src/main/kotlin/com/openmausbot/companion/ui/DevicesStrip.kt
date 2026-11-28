package com.openmausbot.companion.ui

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.Connection

/**
 * Every paired computer across the top of Home. Tap to switch, long-press to
 * rename (saved on this phone only), and the last tile pairs another one.
 * The app always reopens on the computer used last: Session restores the
 * registry's active connection.
 */
@Composable
fun DevicesStrip(onAdd: () -> Unit) {
    val session = LocalCompanion.current.session
    val connections by session.connections.collectAsState()
    val active by session.connection.collectAsState()
    var renaming by remember { mutableStateOf<Connection?>(null) }

    LazyRow(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        contentPadding = PaddingValues(horizontal = 16.dp),
        modifier = Modifier.padding(bottom = 8.dp),
    ) {
        items(connections, key = { it.id }) { computer ->
            DeviceTile(
                label = computer.displayTitle,
                selected = computer.id == active?.id,
                onClick = { session.switchComputer(computer.id) },
                onLongClick = { renaming = computer },
            ) {
                Icon(painterResource(R.drawable.ic_display), contentDescription = null, modifier = Modifier.size(24.dp))
            }
        }
        item(key = "add-device") {
            DeviceTile(label = "Add", selected = false, onClick = onAdd) {
                Icon(rememberVectorPainter(Icons.Filled.Add), contentDescription = null, modifier = Modifier.size(24.dp))
            }
        }
    }

    renaming?.let { computer ->
        var draft by remember(computer.id) { mutableStateOf(computer.customName.orEmpty()) }
        AlertDialog(
            onDismissRequest = { renaming = null },
            title = { Text("Computer nickname") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(value = draft, onValueChange = { draft = it }, singleLine = true,
                        placeholder = { Text(computer.name) })
                    Text("Saved on this phone. Leave it empty to use the computer's name.",
                        style = MaterialTheme.typography.bodySmall, color = secondaryTint)
                }
            },
            confirmButton = {
                TextButton(onClick = { session.renameComputer(computer.id, draft); renaming = null }) { Text("Save") }
            },
            dismissButton = { TextButton(onClick = { renaming = null }) { Text("Cancel") } },
        )
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun DeviceTile(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    onLongClick: (() -> Unit)? = null,
    icon: @Composable () -> Unit,
) {
    val accent = MaterialTheme.colorScheme.primary
    Column(
        modifier = Modifier
            .width(76.dp)
            .clip(RoundedCornerShape(18.dp))
            .combinedClickable(role = Role.Button, onClick = onClick, onLongClick = onLongClick,
                onLongClickLabel = onLongClick?.let { "Rename" })
            .semantics {
                contentDescription = label
                stateDescription = if (selected) "Selected" else ""
            }
            .padding(vertical = 6.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Box(
            modifier = Modifier
                .size(52.dp)
                .background(if (selected) accent else secondaryTint.copy(alpha = 0.14f), CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            CompositionLocalProvider(
                LocalContentColor provides if (selected) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface,
            ) { icon() }
        }
        Text(
            text = label,
            fontSize = 12.sp,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
            color = if (selected) MaterialTheme.colorScheme.onSurface else secondaryTint,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}
