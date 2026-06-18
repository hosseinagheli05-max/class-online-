const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');
const os = require('os');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;

const server = http.createServer((req, res) => {
    const parsedUrl = url.parse(req.url, true);
    let sanitizeUrl = parsedUrl.pathname;

    if (sanitizeUrl === '/api/login-teacher' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => { body += chunk.toString(); });
        req.on('end', () => {
            try {
                const data = JSON.parse(body);
                const teachersData = JSON.parse(fs.readFileSync('./teachers.json', 'utf8'));
                if (teachersData[data.username] && teachersData[data.username] === data.password) {
                    res.writeHead(200, {'Content-Type': 'application/json'});
                    res.end(JSON.stringify({ success: true, name: data.username }));
                } else {
                    res.writeHead(401, {'Content-Type': 'application/json'});
                    res.end(JSON.stringify({ success: false, message: "مشخصات مدرس اشتباه است!" }));
                }
            } catch (e) {
                res.writeHead(400, {'Content-Type': 'application/json'});
                res.end(JSON.stringify({ success: false, message: "خطا" }));
            }
        });
        return;
    }

    let filePath = '.' + sanitizeUrl;
    if (filePath === './') filePath = './index.html';

    fs.readFile(filePath, (err, content) => {
        if (err) {
            res.writeHead(404, {'Content-Type': 'text/plain; charset=utf-8'});
            res.end('فایل یافت نشد!');
        } else {
            let contentType = 'text/html';
            if (path.extname(filePath) === '.css') contentType = 'text/css';
            if (path.extname(filePath) === '.js') contentType = 'text/javascript';
            res.writeHead(200, { 'Content-Type': contentType });
            res.end(content, 'utf-8');
        }
    });
});

const io = new Server(server, {
    maxHttpBufferSize: 1e7,
    cors: { origin: "*" }
});

let currentPoll = null;
let activeUsers = {}; 
let classState = { type: 'placeholder' };

function sendUserListToTeachers() {
    const now = Date.now();
    const userList = Object.keys(activeUsers).map(socketId => {
        const u = activeUsers[socketId];
        const durationSec = Math.floor((now - u.joinTime) / 1000);
        const mins = Math.floor(durationSec / 60);
        const secs = durationSec % 60;
        return {
            id: socketId,
            name: u.name,
            role: u.role,
            timeString: `${mins}:${secs < 10 ? '0'+secs : secs}`,
            permissions: u.permissions,
            handUp: u.handUp || false
        };
    });
    io.to('teachers-room').emit('updateUserList', userList);
}

setInterval(sendUserListToTeachers, 1500);

io.on('connection', (socket) => {
    
    socket.on('joinRoom', (userData) => {
        socket.userName = userData.name;
        socket.userRole = userData.role;
        
        let isTeacher = userData.role === 'teacher' || userData.role === 'مدرس';
        if(isTeacher) {
            socket.join('teachers-room');
        }
        
        activeUsers[socket.id] = {
            name: userData.name,
            role: userData.role,
            joinTime: Date.now(),
            handUp: false,
            permissions: {
                board: isTeacher,
                mic: isTeacher,
                camera: isTeacher
            }
        };
        
        socket.emit('changeClassState', classState);
        socket.emit('updateMyPermissions', activeUsers[socket.id].permissions);
        sendUserListToTeachers();
    });

    socket.on('raiseHand', (data) => {
        if (activeUsers[socket.id]) {
            activeUsers[socket.id].handUp = data.isUp;
            sendUserListToTeachers();
        }
    });

    socket.on('requestPermissionFromStudent', (data) => {
        io.to(data.targetId).emit('askForPermission', { type: data.type, teacherName: socket.userName });
    });

    socket.on('studentPermissionResponse', (data) => {
        if (data.accepted && activeUsers[socket.id]) {
            activeUsers[socket.id].permissions[data.type] = true;
            socket.emit('updateMyPermissions', activeUsers[socket.id].permissions);
            sendUserListToTeachers();
        }
    });

    socket.on('revokePermission', (data) => {
        if (activeUsers[data.targetId]) {
            activeUsers[data.targetId].permissions[data.type] = false;
            io.to(data.targetId).emit('updateMyPermissions', activeUsers[data.targetId].permissions);
            io.to(data.targetId).emit('permissionRevokedAlert', { type: data.type });
            sendUserListToTeachers();
        }
    });

    socket.on('privateMessage', (data) => {
        const senderName = activeUsers[socket.id] ? activeUsers[socket.id].name : "کاربر";
        io.to(data.to).emit('receivePrivateMessage', { fromId: socket.id, fromName: senderName, message: data.message });
        socket.emit('receivePrivateMessage', { fromId: socket.id, fromName: `نجوا به (${data.toName})`, message: data.message });
    });

    socket.on('streamFrame', (frameData) => {
        socket.broadcast.emit('receiveFrame', frameData);
    });

    socket.on('streamAudio', (audioData) => {
        socket.broadcast.emit('receiveAudio', audioData);
    });

    socket.on('teacherMicOpened', () => {
        socket.broadcast.emit('notifyTeacherMic');
    });

    socket.on('chatMessage', (data) => { io.emit('chatMessage', data); });
    socket.on('draw', (data) => { socket.broadcast.emit('draw', data); });
    socket.on('clearCanvas', () => { io.emit('clearCanvas'); });
    socket.on('updateClassState', (state) => { classState = state; socket.broadcast.emit('changeClassState', state); });
    socket.on('createPoll', (pollData) => {
        currentPoll = { question: pollData.question, options: pollData.options, votes: new Array(pollData.options.length).fill(0) };
        io.emit('newPoll', currentPoll);
    });
    socket.on('submitVote', (optionIndex) => {
        if (currentPoll && currentPoll.votes[optionIndex] !== undefined) {
            currentPoll.votes[optionIndex]++;
            io.emit('updateVotes', currentPoll.votes);
        }
    });
    socket.on('closePoll', () => { currentPoll = null; io.emit('pollClosed'); });

    socket.on('disconnect', () => {
        delete activeUsers[socket.id];
        sendUserListToTeachers();
    });
});

server.listen(PORT, '0.0.0.0', () => {
    console.log(`\n======================================================`);
    console.log(`🚀 سرور ارتقا یافته کلاس آنلاین با موفقیت اجرا شد.`);
    console.log(`🔗 لینک ورود روی خود گوشی (ترموکس): http://localhost:${PORT}`);
    
    // پیدا کردن آی پی محلی برای اتصال لپ‌تاپ
    const interfaces = os.networkInterfaces();
    for (let devName in interfaces) {
        interfaces[devName].forEach((iface) => {
            if (iface.family === 'IPv4' && !iface.internal) {
                console.log(`🌐 لینک ورود با لپ‌تاپ (اتصال به یک مودم مشترک): http://${iface.address}:${PORT}`);
            }
        });
    }
    console.log(`======================================================\n`);
});
