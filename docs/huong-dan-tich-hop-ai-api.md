# Hướng dẫn cơ bản: Tích hợp AI API vào sản phẩm

Tài liệu dành cho người xây dựng website, ứng dụng hoặc công cụ sáng tạo muốn thêm tính năng tạo ảnh, video hoặc nội dung bằng AI. Kling được dùng làm ví dụ; các nhà cung cấp khác có thể có địa chỉ, cách xác thực và định dạng dữ liệu khác.

> **Trước khi bắt đầu:** Xác nhận với bên cung cấp API của bạn **địa chỉ API, loại API key, tài liệu, model được phép dùng và cách tính phí**. Nếu mua qua bên trung gian, thông tin này có thể khác API chính thức của Kling; không tự thay địa chỉ hoặc giả định key dùng được ở mọi nơi.

## 1. Hiểu đơn giản về API

API là cách để sản phẩm của bạn gửi yêu cầu đến dịch vụ AI và nhận kết quả.

- **API key:** thông tin xác thực, tương tự chìa khóa để sử dụng dịch vụ.
- **Endpoint:** địa chỉ nhận yêu cầu, chẳng hạn địa chỉ tạo ảnh.
- **Prompt:** mô tả điều bạn muốn tạo.
- **Task ID:** mã của một yêu cầu đang được xử lý; dùng để kiểm tra kết quả.
- **Credits / chi phí:** mỗi lượt tạo có thể tiêu tốn tiền hoặc hạn mức.

Ví dụ, người dùng nhập prompt và nhấn Generate. Ứng dụng gửi yêu cầu đến backend của bạn; backend xác thực và gọi dịch vụ AI. Khi dịch vụ xử lý xong, ứng dụng hiển thị ảnh hoặc video.

```text
Người dùng → Giao diện ứng dụng → Backend của bạn → AI API
Người dùng ← Kết quả / trạng thái ← Backend của bạn ← AI API
```

**Backend** là phần chạy trên máy chủ hoặc môi trường đáng tin cậy, không phải phần mã website chạy trong trình duyệt của khách.

## 2. Chuẩn bị

1. Có tài khoản và API key hợp lệ từ nhà cung cấp.
2. Kiểm tra tài khoản đã được cấp quyền dùng model mong muốn và còn đủ credits.
3. Có một backend hoặc server để gọi API. Chọn công nghệ phù hợp với sản phẩm, ví dụ Node.js, Python hoặc một nền tảng backend khác.
4. Đọc tài liệu của nhà cung cấp để biết endpoint, tham số, giới hạn và giá.

Tài khoản dùng được trên giao diện website của một dịch vụ **không nhất thiết** đã có quyền hoặc credits để dùng API. Hãy xác nhận riêng.

## 3. Tích hợp theo từng bước

### Bước 1: Bảo vệ API key

Lưu key ở backend bằng biến môi trường hoặc dịch vụ quản lý bí mật. **Không đặt key vào mã frontend, ứng dụng di động, repository, ảnh chụp màn hình hoặc log.** Trên môi trường thật, dùng HTTPS và giới hạn ai được phép gọi backend.

Nếu key bị lộ, hãy thu hồi hoặc thay key ngay và kiểm tra lịch sử sử dụng. Nếu người dùng nhập key của riêng họ, vẫn cần HTTPS, chính sách lưu trữ rõ ràng và không ghi key vào log.

### Bước 2: Tạo giao diện

Bắt đầu với các thành phần cơ bản:

- Ô nhập prompt.
- Tùy chọn model và các thiết lập phù hợp, như tỷ lệ ảnh hoặc thời lượng video.
- Nút Generate, trạng thái đang xử lý, thông báo lỗi và khu vực hiển thị kết quả.
- Thông báo rõ rằng việc tạo có thể mất phí.

### Bước 3: Backend gửi yêu cầu tạo

Backend kiểm tra người dùng và dữ liệu, sau đó gửi yêu cầu đến endpoint của nhà cung cấp, kèm API key và các tham số phù hợp.

Ví dụ với **API chính thức Kling Image 4.0**, tại thời điểm viết tài liệu:

```http
POST https://api-singapore.klingai.com/image-generation/kling-4.0
Authorization: Bearer <API_KEY>
Content-Type: application/json
```

```json
{
  "contents": [
    { "type": "prompt", "text": "A small robot in a sunny garden" }
  ],
  "settings": {
    "result_type": "single",
    "n": 1,
    "resolution": "2k",
    "aspect_ratio": "1:1"
  }
}
```

`<API_KEY>` chỉ là ký hiệu minh họa: trong sản phẩm thật, backend lấy key từ cấu hình bảo mật, không viết trực tiếp vào mã.

Một số API trả kết quả ngay; Kling Image 4.0 thường trả về **task ID** trước, ví dụ:

```json
{
  "code": 0,
  "data": {
    "id": "example-task-id",
    "status": "submitted"
  }
}
```

Kiểm tra cả HTTP status và trường `code`; chỉ coi yêu cầu đã được tạo khi phản hồi hợp lệ và có task ID. Lưu task ID gắn với đúng người dùng và yêu cầu.

### Bước 4: Theo dõi trạng thái

Backend có thể kiểm tra định kỳ, hoặc dùng callback nếu nhà cung cấp hỗ trợ. Với API chính thức Kling mới, truy vấn ví dụ:

```http
GET https://api-singapore.klingai.com/tasks?task_ids=<TASK_ID>
Authorization: Bearer <API_KEY>
```

Kết quả nằm trong danh sách `data`; các trạng thái gồm `submitted`, `processing`, `succeeded` và `failed`. Khi `succeeded`, tìm kết quả trong `outputs` của task. Khi `failed`, hiển thị lỗi phù hợp; nếu vẫn đang xử lý, tiếp tục chờ theo giới hạn và hướng dẫn của nhà cung cấp.

Đừng gửi yêu cầu kiểm tra quá dày. Đặt giới hạn thời gian, xử lý mất kết nối và các giới hạn tần suất của API. **Timeout không có nghĩa task đã bị hủy:** kiểm tra task ID trước khi tạo lại để tránh phát sinh thêm phí. Nếu dùng callback, cần kiểm tra tính xác thực theo tài liệu nhà cung cấp trước khi tin nội dung callback.

### Bước 5: Hiển thị và lưu kết quả

Khi task thành công, hiển thị ảnh hoặc video và cho phép người dùng tải xuống. URL kết quả có thể hết hạn; kiểm tra chính sách của nhà cung cấp và lưu file vào hệ thống lưu trữ của bạn nếu cần sử dụng lâu dài. Chỉ tải file từ nguồn đáng tin cậy, kiểm tra định dạng và giới hạn kích thước.

## 4. Ví dụ thử nhanh với Node.js

Ví dụ này chạy **trên máy của developer/backend**, không chạy trong frontend. Cần Node.js 18+ và key có quyền dùng Kling Image 4.0 chính thức. Thiết lập biến môi trường `KLING_API_KEY` trong môi trường chạy, rồi lưu đoạn mã thành một file JavaScript và chạy bằng Node.js.

**Lưu ý:** Chạy ví dụ sẽ tạo một yêu cầu thật và có thể tiêu tốn credits. Đây là ví dụ thử nghiệm, không phải backend hoàn chỉnh để đưa trực tiếp lên internet.

```js
const { randomUUID } = require("node:crypto");
const key = process.env.KLING_API_KEY;
const baseUrl = "https://api-singapore.klingai.com";
const externalTaskId = randomUUID();
let taskId;

async function request(path, options = {}) {
  const response = await fetch(baseUrl + path, {
    ...options,
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json"
    }
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const result = await response.json();
  if (result.code !== 0) throw new Error(`API error ${result.code}: ${result.message}`);
  return result.data;
}

async function main() {
  if (!key) throw new Error("Missing KLING_API_KEY environment variable.");
  console.log("External task ID:", externalTaskId);

  const created = await request("/image-generation/kling-4.0", {
    method: "POST",
    body: JSON.stringify({
      contents: [{ type: "prompt", text: "A small robot in a sunny garden" }],
      settings: { result_type: "single", n: 1, resolution: "2k", aspect_ratio: "1:1" },
      options: { external_task_id: externalTaskId }
    })
  });
  if (!created?.id) throw new Error("The API did not return a task ID.");
  taskId = created.id;
  console.log("Task ID:", taskId);

  for (let attempt = 0; attempt < 20; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 3000));
    const tasks = await request(`/tasks?task_ids=${encodeURIComponent(taskId)}`);
    const task = Array.isArray(tasks) && tasks.find(item => item.id === taskId);
    if (!task) throw new Error("Task was not found in the response.");
    if (task.status === "failed") throw new Error(task.message || "Generation failed.");
    if (task.status === "succeeded") {
      const image = task.outputs?.find(item => item.type === "image" && item.url);
      if (!image) throw new Error("No image URL was returned.");
      console.log("Image URL:", image.url);
      return;
    }
    console.log("Status:", task.status);
  }
  console.log("Still processing. Check the existing task ID again before retrying.");
}

main().catch(error => {
  console.error("Request failed:", error.message);
  if (taskId) console.error("Check the existing task ID before retrying:", taskId);
  else console.error("Check the external task ID with the provider before retrying:", externalTaskId);
});
```

Nếu gửi yêu cầu bị gián đoạn trước khi nhận task ID, dùng external task ID đã in để tra cứu theo tài liệu Kling trước khi thử lại. ID này giúp tra cứu, **không đảm bảo** việc gửi lại sẽ miễn phí hoặc không tạo task trùng.

Nếu dùng nhà cung cấp trung gian, **không chạy nguyên ví dụ này với key của họ** khi chưa xác nhận endpoint và định dạng API. Đừng đưa URL kết quả hoặc dữ liệu người dùng vào log công khai.

## 5. Muốn tạo video thì sao?

Quy trình tương tự: gửi prompt và thiết lập video → nhận task ID → theo dõi → nhận file. Khác biệt chính là endpoint và tham số như thời lượng, độ phân giải, tỷ lệ khung hình, âm thanh hoặc ảnh đầu vào.

Ví dụ API chính thức Kling Video 3.0 text-to-video dùng `POST /text-to-video/kling-3.0`; hãy đọc tài liệu model đó trước khi tích hợp. Thời gian xử lý, giá và quyền truy cập có thể khác tạo ảnh. Không tự áp dụng tham số của model ảnh sang model video.

## 6. Checklist trước khi đưa sản phẩm cho người dùng

- [ ] Key nằm ở backend hoặc hệ thống quản lý bí mật, không lộ ra ứng dụng khách hay log.
- [ ] Backend xác thực người dùng, chỉ cho phép họ xem task và kết quả của chính mình.
- [ ] Có giới hạn lượt dùng, ngân sách và xử lý giới hạn tốc độ để tránh chi phí ngoài ý muốn.
- [ ] Kiểm tra prompt, kích thước file, model và tham số trước khi gửi; bảo vệ backend trước request lạm dụng.
- [ ] Có trạng thái chờ, thông báo lỗi và cách kiểm tra task cũ trước khi gửi lại.
- [ ] Kiểm tra URL, định dạng và kích thước file khi tải kết quả; lưu an toàn nếu cần.
- [ ] Xem lại quyền sử dụng dữ liệu, chính sách riêng tư, điều khoản thương mại và quy định của nhà cung cấp.
- [ ] Thử với một yêu cầu nhỏ, kiểm tra kết quả và chi phí trước khi mở rộng.

## 7. Khi cần nhờ developer hoặc AI hỗ trợ

Bạn có thể gửi yêu cầu như sau, kèm **tài liệu công khai** của nhà cung cấp:

> Hãy giúp tôi tích hợp API tạo ảnh/video vào ứng dụng của tôi. Tôi dùng [công nghệ frontend] và [công nghệ backend]. Hãy tạo luồng gửi yêu cầu, theo dõi task và hiển thị kết quả; giữ API key ở backend, xử lý lỗi và giới hạn chi phí. Hướng dẫn tôi cách cấu hình key bằng biến môi trường, nhưng đừng yêu cầu tôi gửi key thật vào chat.

Điền công nghệ và yêu cầu của sản phẩm vào các vị trí trong ngoặc vuông. Developer vẫn cần kiểm tra giải pháp, bảo mật và chi phí trước khi triển khai.

## Tài liệu tham khảo

- [Kling: Authentication và địa chỉ API](https://kling.ai/document-api/api/get-started/authentication)
- [Kling Image 4.0: tạo ảnh và truy vấn task](https://kling.ai/document-api/api/image/4-0/image-generation)
- [Kling Video 3.0: text-to-video](https://kling.ai/document-api/api/video/3-0-omni/text-to-video)
- [Kling: Callback protocol](https://kling.ai/document-api/api/get-started/callbacks)

Thông số và giá có thể thay đổi. Luôn đối chiếu tài liệu hiện hành của nhà cung cấp trước khi triển khai.
